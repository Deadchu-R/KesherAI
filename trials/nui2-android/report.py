"""Prints files as workflow notices, which the REST API serves with the check run."""
import base64
import sys

# The API cuts an annotation at 4096 characters and keeps 10 notices a step.
SIZE = 4000

title, path, binary = sys.argv[1], sys.argv[2], len(sys.argv) > 3
data = open(path, "rb").read()
text = base64.b64encode(data).decode() if binary else data.decode("utf-8", "replace")


def parts(text):
    """Cuts by bytes: the limit counts them, and a Hebrew letter takes two."""
    part, size = "", 0
    for char in text:
        width = len(char.encode())
        if size + width > SIZE:
            yield part
            part, size = "", 0
        part, size = part + char, size + width
    if part:
        yield part


for index, part in enumerate(parts(text)):
    part = part.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
    print(f"::notice title={title}-{index:02d}::{part}")
