#!/usr/bin/env python3
"""Build a self-contained x64 distribution. Never copy installed profiles or recordings."""

import argparse
import hashlib
import shutil
import subprocess
import tempfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "dist"
NAME = "EVE-Replay-Windows-x64"
PLUGIN = "obs-fightrecorder"
PYTHON = (
    "https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip",
    "52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964",
)
FFMPEG = (
    "https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip",
    "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd",
)


def run(*args, cwd=ROOT):
    subprocess.run([shutil.which(args[0]) or args[0], *args[1:]], cwd=cwd, check=True)


def download(cache, item):
    url, expected = item
    cache.mkdir(parents=True, exist_ok=True)
    path = cache / url.rsplit("/", 1)[-1]
    if not path.exists():
        with urllib.request.urlopen(url, timeout=90) as response, path.open("wb") as dst:
            shutil.copyfileobj(response, dst)
    with path.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != expected:
            raise ValueError(f"SHA-256 mismatch for {path}")
    return zipfile.ZipFile(path)


def runtime(stage):
    with download(OUTPUT / "downloads", PYTHON) as archive:
        archive.extractall(stage / "runtime")
    (stage / "runtime/python314._pth").write_text(
        "python314.zip\n.\nLib/site-packages\n..\nimport site\n", encoding="ascii"
    )
    requirements = stage.parent / "dependencies.txt"
    run("uv", "export", "--locked", "--no-dev", "--no-emit-project", "--quiet", "-o", requirements)
    run(
        "uv",
        "pip",
        "install",
        "--target",
        stage / "runtime/Lib/site-packages",
        "--python-platform",
        "x86_64-pc-windows-msvc",
        "--python-version",
        "3.14",
        "--only-binary",
        ":all:",
        "--require-hashes",
        "-r",
        requirements,
    )
    # uv's optional command wrappers name the build machine's interpreter.
    # The distribution imports these packages directly from embedded Python.
    for directory in ("bin", "Scripts"):
        wrappers = stage / "runtime/Lib/site-packages" / directory
        if wrappers.is_dir():
            shutil.rmtree(wrappers)
    (stage / "tools").mkdir()
    with download(OUTPUT / "downloads", FFMPEG) as archive:
        for name in ("bin/ffmpeg.exe", "bin/ffprobe.exe", "LICENSE", "README.txt"):
            with archive.open(f"ffmpeg-9.1-essentials_build/{name}") as src:
                with (stage / "tools" / Path(name).name).open("wb") as dst:
                    shutil.copyfileobj(src, dst)


def plugin(stage, prebuilt):
    if prebuilt is None:
        obs = ROOT / "obs"
        run("cmake", "--preset", "windows-x64", cwd=obs)
        run("cmake", "--build", "--preset", "windows-x64", "--parallel", cwd=obs)
        prebuilt = stage.parent / "plugins"
        run(
            "cmake",
            "--install",
            obs / "build_x64",
            "--config",
            "RelWithDebInfo",
            "--prefix",
            prebuilt,
            cwd=obs,
        )
    for file in (f"{PLUGIN}.dll", "data/locale/en-US.ini"):
        target = stage / "plugins" / PLUGIN / file
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(prebuilt / PLUGIN / file, target)
    # Include the corresponding plugin source, build files and license.
    obs = ROOT / "obs"
    dest = stage / "obs"
    for folder in ("src", "data", "cmake", "tests"):
        shutil.copytree(
            obs / folder,
            dest / folder,
            ignore=shutil.ignore_patterns("__pycache__", ".CMakeBuildNumber"),
        )
    for name in (
        "LICENSE",
        "README.md",
        "CMakeLists.txt",
        "CMakePresets.json",
        "buildspec.json",
        "build-aux/install-flatpak",
    ):
        (dest / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(obs / name, dest / name)


def application(stage):
    for folder, files in (
        ("review", [p.name for p in (ROOT / "review").glob("*.py")]),
        ("legcord", ["renderer.js", "manifest.json"]),
        ("scripts", ["windows.cmd", "dashboard.py"]),
    ):
        (stage / folder).mkdir()
        for name in files:
            source = ROOT / folder / name
            target = stage / folder / name
            if name.endswith(".cmd"):
                target.write_text(
                    source.read_text(encoding="ascii"), encoding="ascii", newline="\r\n"
                )
            else:
                shutil.copyfile(source, target)
    for name in ("README.md", "README.ko.md"):
        shutil.copyfile(ROOT / name, stage / name)
    run("npm", "--prefix", "web", "ci", "--no-audit", "--no-fund")
    run("npm", "--prefix", "web", "run", "build", "--", "--outDir", stage / "web/dist")
    (stage / "licenses").mkdir()
    for package in (
        "react",
        "react-dom",
        "scheduler",
        "lucide-react",
        "@fontsource/ibm-plex-mono",
        "@fontsource-variable/noto-sans-kr",
        "@fontsource-variable/space-grotesk",
    ):
        shutil.copyfile(
            ROOT / "web/node_modules" / package / "LICENSE",
            stage / "licenses" / (package.replace("/", "-") + ".txt"),
        )
    for name, action in {
        "Install": "install --with-obs --open",
        "Dashboard": "start --open",
        "Stop": "stop",
        "Rollback": "remove",
    }.items():
        cmd = (
            '@echo off\ncd /d "%~dp0"\n'
            f"call scripts\\windows.cmd {action} %*\n"
            "if errorlevel 1 (\n    pause\n    exit /b 1\n)\n"
        )
        (stage / f"{name}.cmd").write_text(cmd, encoding="ascii", newline="\r\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plugin-dir", type=Path, help="Existing cmake --install prefix")
    args = parser.parse_args()
    OUTPUT.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=OUTPUT) as temp:
        stage = Path(temp) / NAME
        stage.mkdir()
        plugin(stage, args.plugin_dir)
        runtime(stage)
        application(stage)
        output = OUTPUT / (NAME + ".zip")
        tmp = Path(temp) / output.name
        with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for file in sorted(stage.rglob("*")):
                if file.is_file() and "__pycache__" not in file.parts:
                    archive.write(file, file.relative_to(stage.parent))
        tmp.replace(output)
    print(output)


if __name__ == "__main__":
    main()
