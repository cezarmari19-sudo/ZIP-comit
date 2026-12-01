import asyncio
import os
import re
import shutil
import stat
import subprocess
import tempfile
import uuid
import zipfile
from contextlib import suppress
from pathlib import Path, PurePosixPath
from typing import List

from fastapi import APIRouter, BackgroundTasks, FastAPI, File, Form, HTTPException, Query, UploadFile
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import ASCENDING, DESCENDING, IndexModel
import logging
from pydantic import BaseModel, Field
from datetime import datetime, timezone


ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

# MongoDB connection
mongo_url = os.environ['MONGO_URL']
client = AsyncIOMotorClient(mongo_url)
db = client[os.environ['DB_NAME']]

# One entry per collection: every field a route filters, sorts or dedupes on. Add the index in the same edit as the query.
INDEXES: dict[str, list[IndexModel]] = {
    "status_checks": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("timestamp", DESCENDING)], name="timestamp_desc"),
    ],
}


async def ensure_indexes() -> None:
    for collection, models in INDEXES.items():
        for model in models:  # one at a time so a bad spec skips only itself
            try:
                await db[collection].create_indexes([model])
            except Exception as exc:  # never block boot on an index; the log line names what to fix
                logging.getLogger(__name__).error("ensure_indexes(%s.%s): %s", collection, model.document["name"], exc)

# Create the main app without a prefix
app = FastAPI()

# Probe endpoint for the deployer and pod health checks: root-level (not /api), no DB call.
@app.get("/health", include_in_schema=False)
@app.head("/health", include_in_schema=False)
async def health():
    return {"status": "ok"}

# Create a router with the /api prefix
api_router = APIRouter(prefix="/api")


# Define Models
class StatusCheck(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    client_name: str
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

class StatusCheckCreate(BaseModel):
    client_name: str


MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024
MAX_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024
MAX_ARCHIVE_MEMBERS = 200_000
GIT_TIMEOUT_SECONDS = 900
REPO_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


def _redact(value: str, token: str) -> str:
    return value.replace(token, "[REDACTED]") if token else value


def _git_error(result: subprocess.CompletedProcess[str], token: str) -> str:
    output = (result.stderr or result.stdout or "Git command failed").strip()
    output = _redact(output, token)
    return output[-1200:]


def _run_git(args: list[str], cwd: Path | None, env: dict[str, str], token: str) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            ["git", *args],
            cwd=str(cwd) if cwd else None,
            env=env,
            capture_output=True,
            text=True,
            timeout=GIT_TIMEOUT_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(status_code=504, detail={"code": "GIT_TIMEOUT", "message": "GitHub took too long to respond."}) from exc


def _validate_request(username: str, repository: str, branch: str, commit_message: str, token: str) -> None:
    if not username.strip() or not token.strip():
        raise HTTPException(status_code=422, detail={"code": "MISSING_CREDENTIALS", "message": "Username and token are required."})
    if not REPO_PATTERN.fullmatch(repository.strip()):
        raise HTTPException(status_code=422, detail={"code": "INVALID_REPOSITORY", "message": "Use the owner/repository format."})
    if not branch.strip() or any(char.isspace() for char in branch) or branch.startswith("-") or ".." in branch or "@{" in branch:
        raise HTTPException(status_code=422, detail={"code": "INVALID_BRANCH", "message": "Enter a valid Git branch name."})
    if not commit_message.strip():
        raise HTTPException(status_code=422, detail={"code": "MISSING_MESSAGE", "message": "A commit message is required."})


def _make_git_env(username: str, token: str, askpass_path: Path) -> dict[str, str]:
    env = os.environ.copy()
    env.update(
        {
            "GIT_ASKPASS": str(askpass_path),
            "GIT_TERMINAL_PROMPT": "0",
            "GIT_USERNAME": username,
            "GIT_TOKEN": token,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": os.devnull,
        }
    )
    return env


def _safe_zip_members(archive: Path) -> list[zipfile.ZipInfo]:
    try:
        with zipfile.ZipFile(archive) as zip_file:
            members = zip_file.infolist()
            if len(members) > MAX_ARCHIVE_MEMBERS:
                raise HTTPException(status_code=413, detail={"code": "ARCHIVE_TOO_LARGE", "message": "The ZIP contains too many files."})
            total_size = 0
            safe_members: list[zipfile.ZipInfo] = []
            for member in members:
                normalized = member.filename.replace("\\", "/")
                path = PurePosixPath(normalized)
                if normalized.startswith("/") or re.match(r"^[A-Za-z]:", normalized) or ".." in path.parts:
                    raise HTTPException(status_code=400, detail={"code": "UNSAFE_ARCHIVE", "message": "The ZIP contains an unsafe path."})
                relative = "/".join(part for part in path.parts if part not in ("", "."))
                if not relative or relative == ".git" or relative.startswith(".git/"):
                    raise HTTPException(status_code=400, detail={"code": "UNSAFE_ARCHIVE", "message": "The ZIP cannot contain repository metadata."})
                mode = (member.external_attr >> 16) & 0o170000
                if mode == stat.S_IFLNK:
                    raise HTTPException(status_code=400, detail={"code": "UNSAFE_ARCHIVE", "message": "Symbolic links are not allowed in ZIP uploads."})
                total_size += max(member.file_size, 0)
                if total_size > MAX_UNCOMPRESSED_BYTES:
                    raise HTTPException(status_code=413, detail={"code": "ARCHIVE_TOO_LARGE", "message": "The extracted project is too large."})
                safe_members.append(member)
            return safe_members
    except zipfile.BadZipFile as exc:
        raise HTTPException(status_code=400, detail={"code": "INVALID_ZIP", "message": "Choose a valid .zip archive."}) from exc


def _extract_zip(archive: Path, worktree: Path, members: list[zipfile.ZipInfo]) -> list[str]:
    files: list[str] = []
    root = worktree.resolve()
    with zipfile.ZipFile(archive) as zip_file:
        for member in members:
            normalized = member.filename.replace("\\", "/")
            path = PurePosixPath(normalized)
            relative = "/".join(part for part in path.parts if part not in ("", "."))
            target = (worktree / relative).resolve()
            try:
                target.relative_to(root)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail={"code": "UNSAFE_ARCHIVE", "message": "The ZIP contains an unsafe path."}) from exc
            if member.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with zip_file.open(member) as source, target.open("wb") as destination:
                shutil.copyfileobj(source, destination, length=1024 * 1024)
            files.append(relative)
    return files


def _remove_for_override(target: Path) -> None:
    if target.is_dir() and not target.is_symlink():
        shutil.rmtree(target)
    elif target.exists() or target.is_symlink():
        target.unlink()


def _perform_commit(
    archive: Path,
    username: str,
    token: str,
    repository: str,
    branch: str,
    commit_message: str,
    force_conflicts: bool,
) -> dict[str, object]:
    remote = f"https://github.com/{repository}.git"
    members = _safe_zip_members(archive)
    with tempfile.TemporaryDirectory(prefix="zip-git-") as temp_dir:
        temp_root = Path(temp_dir)
        worktree = temp_root / "repository"
        askpass = temp_root / "askpass.sh"
        askpass.write_text(
            "#!/bin/sh\ncase \"$1\" in\n  *Username*) printf '%s\\n' \"$GIT_USERNAME\" ;;\n  *) printf '%s\\n' \"$GIT_TOKEN\" ;;\nesac\n",
            encoding="utf-8",
        )
        askpass.chmod(0o700)
        env = _make_git_env(username, token, askpass)

        clone = _run_git(["clone", "--branch", branch, "--single-branch", remote, str(worktree)], None, env, token)
        if clone.returncode != 0:
            shutil.rmtree(worktree, ignore_errors=True)
            clone = _run_git(["clone", remote, str(worktree)], None, env, token)
            if clone.returncode != 0:
                raise HTTPException(status_code=400, detail={"code": "CLONE_FAILED", "message": _git_error(clone, token)})
            checkout = _run_git(["checkout", "-b", branch], worktree, env, token)
            if checkout.returncode != 0:
                raise HTTPException(status_code=400, detail={"code": "BRANCH_FAILED", "message": _git_error(checkout, token)})
        else:
            local_branch = _run_git(["show-ref", "--verify", f"refs/heads/{branch}"], worktree, env, token)
            if local_branch.returncode != 0:
                checkout = _run_git(["checkout", "-b", branch], worktree, env, token)
                if checkout.returncode != 0:
                    raise HTTPException(status_code=400, detail={"code": "BRANCH_FAILED", "message": _git_error(checkout, token)})

        zip_paths = []
        for member in members:
            normalized = member.filename.replace("\\", "/")
            relative = "/".join(part for part in PurePosixPath(normalized).parts if part not in ("", "."))
            if not member.is_dir():
                zip_paths.append(relative)
        conflicts = [path for path in zip_paths if (worktree / path).exists() or (worktree / path).is_symlink()]
        if conflicts and not force_conflicts:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "CONFLICTS",
                    "message": "Some ZIP paths already exist on the selected branch.",
                    "conflicts": conflicts[:100],
                    "conflict_count": len(conflicts),
                },
            )
        if force_conflicts:
            for path in conflicts:
                _remove_for_override(worktree / path)
        changed_files = _extract_zip(archive, worktree, members)
        add = _run_git(["add", "--all", "--", "."], worktree, env, token)
        if add.returncode != 0:
            raise HTTPException(status_code=400, detail={"code": "STAGE_FAILED", "message": _git_error(add, token)})
        staged_check = _run_git(["diff", "--cached", "--quiet"], worktree, env, token)
        if staged_check.returncode == 0:
            raise HTTPException(status_code=400, detail={"code": "NO_CHANGES", "message": "The ZIP does not add any new changes."})
        for key, value in (("user.name", "ZIP Git Commit"), ("user.email", "zip-git-commit@users.noreply.github.com")):
            config = _run_git(["config", key, value], worktree, env, token)
            if config.returncode != 0:
                raise HTTPException(status_code=400, detail={"code": "CONFIG_FAILED", "message": _git_error(config, token)})
        commit = _run_git(["commit", "-m", commit_message], worktree, env, token)
        if commit.returncode != 0:
            raise HTTPException(status_code=400, detail={"code": "COMMIT_FAILED", "message": _git_error(commit, token)})
        push = _run_git(["push", "--set-upstream", "origin", branch], worktree, env, token)
        if push.returncode != 0:
            raise HTTPException(status_code=409, detail={"code": "PUSH_FAILED", "message": _git_error(push, token)})
        sha = _run_git(["rev-parse", "HEAD"], worktree, env, token)
        if sha.returncode != 0:
            raise HTTPException(status_code=500, detail={"code": "SHA_FAILED", "message": "The commit was pushed, but its SHA could not be read."})
        commit_sha = sha.stdout.strip()
        return {"status": "success", "sha": commit_sha, "commit_url": f"https://github.com/{repository}/commit/{commit_sha}", "changed_files": len(changed_files)}

# Add your routes to the router instead of directly to app
@api_router.get("/")
async def root():
    return {"message": "ZIP Git Commit API"}


@api_router.get("/source-archive", response_class=FileResponse)
async def source_archive(background_tasks: BackgroundTasks):
    """Create a downloadable source archive without secrets or installed dependencies."""
    source_root = ROOT_DIR.parent.resolve()
    archive_path = Path(tempfile.mkstemp(prefix="zip-git-source-", suffix=".zip")[1])
    excluded_names = {".git", "node_modules", ".expo", ".metro-cache", "__pycache__", ".pytest_cache", ".ruff_cache", "test_reports", "memory"}
    excluded_files = {".env", archive_path.name, "zip-git-commit-source.zip"}
    try:
        with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for current, directories, files in os.walk(source_root):
                current_path = Path(current)
                directories[:] = [name for name in directories if name not in excluded_names and not name.startswith(".") or name == ".github"]
                for filename in files:
                    if filename in excluded_files or filename.endswith(".pyc"):
                        continue
                    file_path = current_path / filename
                    relative = file_path.relative_to(source_root)
                    if any(part in excluded_names for part in relative.parts) or any(part == ".env" for part in relative.parts):
                        continue
                    archive.write(file_path, relative.as_posix())
    except Exception:
        archive_path.unlink(missing_ok=True)
        raise
    background_tasks.add_task(archive_path.unlink, missing_ok=True)
    return FileResponse(
        archive_path,
        media_type="application/zip",
        filename="zip-git-commit-source.zip",
        background=background_tasks,
    )


@api_router.post("/commit")
async def commit_zip(
    github_username: str = Form(...),
    github_token: str = Form(...),
    repository: str = Form(...),
    branch: str = Form("main"),
    commit_message: str = Form(...),
    force_conflicts: bool = Form(False),
    archive: UploadFile = File(...),
):
    """Clone a branch, safely merge the ZIP tree, and push a real Git commit."""
    _validate_request(github_username, repository, branch, commit_message, github_token)
    filename = archive.filename or ""
    if not filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail={"code": "INVALID_ZIP", "message": "Choose a .zip archive."})
    with tempfile.NamedTemporaryFile(prefix="zip-upload-", suffix=".zip", delete=False) as uploaded:
        archive_path = Path(uploaded.name)
        size = 0
        while chunk := await archive.read(1024 * 1024):
            size += len(chunk)
            if size > MAX_ARCHIVE_BYTES:
                archive_path.unlink(missing_ok=True)
                raise HTTPException(status_code=413, detail={"code": "ARCHIVE_TOO_LARGE", "message": "The ZIP file is too large."})
            uploaded.write(chunk)
    try:
        return await asyncio.to_thread(
            _perform_commit,
            archive_path,
            github_username.strip(),
            github_token,
            repository.strip(),
            branch.strip(),
            commit_message.strip(),
            force_conflicts,
        )
    finally:
        archive_path.unlink(missing_ok=True)

@api_router.post("/status", response_model=StatusCheck)
async def create_status_check(input: StatusCheckCreate):
    status_dict = input.dict()
    status_obj = StatusCheck(**status_dict)
    _ = await db.status_checks.insert_one(status_obj.dict())
    return status_obj

@api_router.get("/status", response_model=List[StatusCheck])
async def get_status_checks(limit: int = Query(20, ge=1, le=100)):
    status_checks = await db.status_checks.find({}, {"_id": 0}).sort("timestamp", -1).limit(limit).to_list(limit)
    return [StatusCheck(**status_check) for status_check in status_checks]

# Include the router in the main app
app.include_router(api_router)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

@app.on_event("startup")
async def start_index_build():
    app.state.index_task = asyncio.create_task(ensure_indexes())  # background: a big index build must not block boot

@app.on_event("shutdown")
async def shutdown_db_client():
    app.state.index_task.cancel()  # stop a build still running before its client closes
    with suppress(asyncio.CancelledError):
        await app.state.index_task
    client.close()
