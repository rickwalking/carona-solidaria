import asyncio

from app.worker.process import main

if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
