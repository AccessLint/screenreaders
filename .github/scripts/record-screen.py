"""Record the runner's display while a test command runs."""

import os
from pathlib import Path
import pty
import subprocess
import sys


def record_screen(movie: Path, command: list[str]) -> int:
    terminal, recorder_input = pty.openpty()
    with os.fdopen(terminal, "wb", buffering=0) as keyboard:
        with os.fdopen(recorder_input, "rb", buffering=0) as stdin:
            recorder = subprocess.Popen(
                ["/usr/sbin/screencapture", "-x", "-v", "-D1", str(movie)], stdin=stdin
            )

        try:
            test_status = subprocess.run(command, check=False).returncode
        finally:
            # In terminal mode, a keystroke asks macOS to finish writing the movie.
            if recorder.poll() is None:
                keyboard.write(b"\n")
            try:
                recorder.wait(timeout=15)
            except subprocess.TimeoutExpired:
                recorder.kill()
                recorder.wait()

    if recorder.returncode != 0 or not movie.is_file() or movie.stat().st_size == 0:
        print("::error::macOS did not save the Playwright screen recording.", file=sys.stderr)
        return test_status or 1
    return test_status


if __name__ == "__main__":
    sys.exit(record_screen(Path(sys.argv[1]), sys.argv[2:]))
