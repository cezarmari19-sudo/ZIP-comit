"""Regression checks for health and upload validation/security rejection paths."""
import io
import os
import secrets
import zipfile

import pytest
import requests
from dotenv import dotenv_values


ENV = dotenv_values("/app/frontend/.env")
BASE_URL = (os.environ.get("EXPO_BACKEND_URL") or ENV.get("EXPO_PUBLIC_BACKEND_URL") or "").rstrip("/")


@pytest.fixture
def api_client():
    return requests.Session()


def zip_bytes(filename="nested/file.txt", content=b"safe"):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        archive.writestr(filename, content)
    return stream.getvalue()


def commit_form():
    return {
        "github_username": "TEST_user",
        "github_token": secrets.token_hex(16),
        "repository": "owner/repository",
        "branch": "main",
        "commit_message": "TEST validation",
    }


def test_api_root(api_client):
    response = api_client.get(f"{BASE_URL}/api/", timeout=20)
    assert response.status_code == 200
    assert response.json()["message"] == "ZIP Git Commit API"


def test_invalid_repository_rejected_without_token_leak(api_client):
    form = commit_form()
    form["repository"] = "not-a-repository"
    response = api_client.post(f"{BASE_URL}/api/commit", data=form, files={"archive": ("project.zip", zip_bytes())}, timeout=20)
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "INVALID_REPOSITORY"
    assert form["github_token"] not in response.text


def test_non_zip_rejected(api_client):
    response = api_client.post(f"{BASE_URL}/api/commit", data=commit_form(), files={"archive": ("project.txt", b"not zip")}, timeout=20)
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "INVALID_ZIP"


def test_unsafe_zip_path_rejected(api_client):
    response = api_client.post(f"{BASE_URL}/api/commit", data=commit_form(), files={"archive": ("project.zip", zip_bytes("../escape.txt"))}, timeout=20)
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "UNSAFE_ARCHIVE"