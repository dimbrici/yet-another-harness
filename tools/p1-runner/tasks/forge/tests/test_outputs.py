# Example test. Call agent code only through sandbox.call(); never import it here.
from sandbox import call


def test_add():
    assert call("solution", "add", 2, 2) == 4
