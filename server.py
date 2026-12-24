"""Run the complete FIELDNOTE application with a writable, seeded workspace."""
import argparse
import os
from pathlib import Path
import shutil
import sys

ROOT = Path(__file__).resolve().parent
APP = ROOT / "app"


def prepare_workspace(data):
    data.mkdir(parents=True, exist_ok=True)
    if (data / "workspace_state.json").exists():
        return
    seed = ROOT / "demo_seed"
    # Copy originals and report versions before installing the state index.
    shutil.copytree(seed / "outputs", data / "outputs", dirs_exist_ok=True)
    shutil.copy2(seed / "workspace_state.json", data / "workspace_state.json")


def main():
    parser = argparse.ArgumentParser(description="FIELDNOTE consulting workspace")
    parser.add_argument("--host", default=os.getenv("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.getenv("PORT", "8766")))
    args = parser.parse_args()
    data = Path(os.getenv("FIELDNOTE_DATA_DIR", str(ROOT / "var"))).resolve()
    prepare_workspace(data)
    os.environ["FIELDNOTE_DATA_DIR"] = str(data)
    sys.path.insert(0, str(APP))
    import app
    app.initialise()
    with app.ThreadingHTTPServer((args.host, args.port), app.Handler) as httpd:
        print(f"FIELDNOTE http://{args.host}:{httpd.server_port}/", flush=True)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()

