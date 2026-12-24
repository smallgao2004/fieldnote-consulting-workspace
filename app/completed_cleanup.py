"""One-time cleanup of completed showcase activity requested by the workspace owner."""
from pathlib import Path
import json
import zipfile

MARKER = 'completed-showcase-clean-v1'


def apply(data_dir, app_root):
    root = Path(data_dir)
    marker = root / (MARKER + '.json')
    if marker.exists():
        return False
    # Reports, receipts, API settings and other projects are outside this cleanup.
    for name in ('demo_activity.json', 'demo_discussions.json'):
        path = root / name
        if path.exists():
            path.unlink()
    origins = root / 'outputs' / 'projects' / 'demo-completed' / 'comment_origins'
    with zipfile.ZipFile(Path(app_root) / 'examples' / 'completed-project.zip') as package:
        baseline = json.loads(package.read('project.json'))
    retained = {comment['id'] for comment in baseline.get('comments', [])}
    if origins.is_dir():
        for path in origins.glob('*.json'):
            if path.stem not in retained:
                path.unlink()
    root.mkdir(parents=True, exist_ok=True)
    marker.write_text(json.dumps({'version': MARKER, 'project': 'demo-completed'}), encoding='utf8')
    return True
