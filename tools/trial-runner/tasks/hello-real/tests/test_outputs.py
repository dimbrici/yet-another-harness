from pathlib import Path


def test_hello_file_content():
    # Whitespace is not what this task measures; a trailing newline is not a failure.
    assert Path("/app/hello.txt").read_text().strip() == "hello from trial"
