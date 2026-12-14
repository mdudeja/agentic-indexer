"""Module doc."""
import os
import os.path as osp
from .models import User, Group as G
from ..util import helpers
from typing import *

MAX_SIZE = 10
_private = 1


class Repo(Base, mixins.Audit):
    """Stores users."""

    limit = 5

    def __init__(self, db):
        self.db = db

    @property
    def size(self) -> int:
        """Number of users."""
        local = 3
        return len(self.db)

    def _hidden(self):
        raise NotFound("x")


def load(path: str) -> User:
    key = os.environ["API_KEY"]
    other = os.getenv("OTHER")
    def inner():
        return helpers.parse(path)
    return Repo(G).load(osp.join(path, MAX_SIZE))


@dataclass
class Settings:
    debug: bool = False


async def fetch_all(repo: "Repo") -> list[User]:
    return [u async for u in repo.iter()]
