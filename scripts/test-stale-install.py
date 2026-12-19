import os
import pathlib
import shutil
import subprocess
import tempfile

SOURCE = pathlib.Path(__file__).resolve().parent.parent


def run(command, cwd, env, expected=0):
    result = subprocess.run(command, cwd=cwd, env=env, text=True, capture_output=True, timeout=180)
    if result.returncode != expected:
        raise AssertionError((command, result.returncode, result.stdout, result.stderr))
    return result


with tempfile.TemporaryDirectory(prefix="tesselate-stale-install-") as temporary:
    root = pathlib.Path(temporary).resolve()
    checkout = root / "checkout"
    checkout.mkdir()
    files = subprocess.check_output(["git", "ls-files", "-z"], cwd=SOURCE).decode().split("\0")
    for name in filter(None, files):
        source = SOURCE / name
        if source.is_file():
            destination = checkout / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, destination)
    build_env = os.environ.copy()
    build_env.pop("CARGO_TARGET_DIR", None)
    build_env.pop("RUSTFLAGS", None)
    build = ["cargo", "build", "--locked", "--offline", "--quiet"]
    run(build, checkout, build_env)
    home = root / "home"
    workspace = root / "workspace"
    home.mkdir()
    workspace.mkdir()
    install_env = {"PATH": os.environ["PATH"], "HOME": str(home),
                   "FREEHAND_HOME": str(home / ".freehand"), "TESSELATE_WORKSPACE_ROOT": str(workspace)}
    state = root / "state"
    binary = checkout / "target/debug/tesselate"
    installs = {"freehand": state / "freehand-bridge/tesselate.ts",
                "omp": home / ".omp/agent/extensions/tesselate.ts"}
    for harness in installs:
        run([str(binary), "--state-dir", str(state), "install", harness], checkout, install_env)
    original = (checkout / "omp/tesselate.ts").read_bytes()
    assert all(path.read_bytes() == original for path in installs.values())
    asset = checkout / "omp/tesselate.ts"
    metadata = asset.stat()
    asset.write_bytes(original + b"\n// stale asset fixture\n")
    os.utime(asset, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
    run(build, checkout, build_env)
    for harness, destination in installs.items():
        result = run([str(binary), "--state-dir", str(state), "install", harness], checkout, install_env, 2)
        assert "omp/tesselate.ts" in result.stderr and "binary is stale" in result.stderr, result.stderr
        assert destination.read_bytes() == original
    os.utime(asset, None)
    run(build, checkout, build_env)
    for harness, destination in installs.items():
        run([str(binary), "--state-dir", str(state), "install", harness], checkout, install_env)
        assert destination.read_bytes() == asset.read_bytes()
    print("PASS stale local bridge rejected without modifying installations; rebuild installs both current assets")
