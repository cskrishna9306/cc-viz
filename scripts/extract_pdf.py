#!/usr/bin/env python3
"""
Print the text of a statement PDF, page by page, preserving layout where possible.

Usage:
    python3 extract_pdf.py statement.pdf [--password PW]

Tries pdfplumber, then pypdf, then the `pdftotext -layout` CLI (poppler), and prints
the backend used to stderr. Exits 3 if no backend is installed.
"""

# Import standard packages
import argparse
import shutil
import subprocess
import sys


class NoBackendError(RuntimeError):
    """
    Raised when none of the PDF backends is installed.
    """


def extract_pages(path: str, password: str | None = None) -> tuple[str, list[str]]:
    """
    Extract a PDF's text page by page, keeping layout where the backend can.

    Tries pdfplumber, then pypdf, then the `pdftotext -layout` CLI (poppler).

    Args:
        path (str): The statement PDF.
        password (str | None): The PDF's password, if it is encrypted.

    Returns:
        tuple[str, list[str]]: The backend used and each page's text.
    """
    failures = []
    for name, backend in (
        ("pdfplumber", with_pdfplumber),
        ("pypdf", with_pypdf),
        ("pdftotext", with_pdftotext),
    ):
        try:
            return name, backend(path, password)
        except ImportError:
            continue
        except Exception as error:
            # The backend is installed but failed on this file; try the next one.
            failures.append(f"{name}: {error}")
    if failures:
        raise ValueError("Every PDF backend failed: " + "; ".join(failures))
    raise NoBackendError(
        "No PDF backend available. Install one: `pip install pdfplumber` (or pypdf), "
        "or `brew install poppler` for pdftotext."
    )


def with_pdfplumber(path: str, password: str | None) -> list[str]:
    """
    Extract with pdfplumber's layout mode.
    """
    import pdfplumber

    with pdfplumber.open(path, password=password or None) as pdf:
        return [page.extract_text(layout=True) or "" for page in pdf.pages]


def with_pypdf(path: str, password: str | None) -> list[str]:
    """
    Extract with pypdf's layout mode.
    """
    from pypdf import PdfReader

    reader = PdfReader(path)
    if reader.is_encrypted:
        reader.decrypt(password or "")
    return [page.extract_text(extraction_mode="layout") or "" for page in reader.pages]


def with_pdftotext(path: str, password: str | None) -> list[str]:
    """
    Extract with poppler's pdftotext CLI; pages are separated by form feeds.
    """
    exe = shutil.which("pdftotext")
    if not exe:
        raise ImportError("pdftotext not on PATH")
    command = [exe, "-layout", *(["-upw", password] if password else []), path, "-"]
    result = subprocess.run(command, check=True, capture_output=True, text=True)
    return result.stdout.split("\f")


def main() -> None:
    """
    Main function to print the PDF's text page by page.
    """
    parser = argparse.ArgumentParser(
        description="Print a statement PDF's text by page."
    )
    parser.add_argument("pdf", help="statement PDF")
    parser.add_argument("--password", help="password for an encrypted PDF")
    args = parser.parse_args()

    try:
        backend, pages = extract_pages(args.pdf, args.password)
    except NoBackendError as error:
        print(f"Error: {error}", file=sys.stderr)
        raise SystemExit(3)
    except ValueError as error:
        print(f"Error: {error}", file=sys.stderr)
        raise SystemExit(1)

    print(f"[extracted with {backend}: {len(pages)} pages]", file=sys.stderr)
    for number, text in enumerate(pages, 1):
        if text.strip():
            print(f"\n===== page {number} =====\n{text.rstrip()}")


if __name__ == "__main__":
    main()
