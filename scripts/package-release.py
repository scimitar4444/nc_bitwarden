#!/usr/bin/env python3
"""Build a complete installable archive with separate web, legacy-native and personal-native assets."""

from pathlib import Path
import gzip
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile


ROOT = Path(__file__).resolve().parent.parent
VERSION = json.loads((ROOT / "package.json").read_text())["version"]
FLAGS = ["VITE_WARDEN_ZENTRAL_UNLOCK_PROTOTYPE", "VITE_WARDEN_ZENTRAL_SESSION_RESUME_PROTOTYPE", "VITE_WARDEN_ZENTRAL_PERSONAL_VAULT"]
ENTRIES = dict(re.findall(
    r"public const (WEB_ENTRY|NATIVE_ENTRY|PERSONAL_NATIVE_ENTRY|SETTINGS_ENTRY|ADMIN_ENTRY|NATIVE_UPDATE_ENTRY) = '([^']+)';",
    (ROOT / "lib/AppInfo/AppConstants.php").read_text(),
))
assert len(ENTRIES) == 6 and all(re.fullmatch(r"nc_bitwarden-[a-z-]+-" + re.escape(VERSION) + r"-[0-9a-f]{12}", name) for name in ENTRIES.values())
assert not subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT, text=True).strip(), "Commit sources before packaging"
COMMIT = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
EPOCH = int(subprocess.check_output(["git", "show", "-s", "--format=%ct", "HEAD"], cwd=ROOT, text=True))
OUT = ROOT / "build"
OUT.mkdir(exist_ok=True)
ARCHIVE = OUT / f"nc_bitwarden-{VERSION}.tar.gz"
MODULE_REFS = re.compile(r'''(?:from\s*|import\s*\()["'](\./[^"']+\.mjs)["']''')
CSS_REFS = re.compile(r'''@import\s+(?:url\()?['"](\./[^'"]+\.css)['"]''')


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


with tempfile.TemporaryDirectory(prefix="warden-release-") as temporary:
    temporary = Path(temporary)
    variants = {}
    for mode in ["web", "native", "personal"]:
        for folder in ["js", "css"]:
            path = ROOT / folder
            assert not path.is_symlink(), "Generated asset folder must not be a symlink"
            if path.exists():
                shutil.rmtree(path)
        env = os.environ.copy()
        for flag in FLAGS:
            env.pop(flag, None)
        if mode in ["native", "personal"]:
            env.update({flag: "true" for flag in FLAGS[:2]})
        if mode == "personal":
            env[FLAGS[2]] = "true"
        subprocess.run(["npm", "run", "build"], cwd=ROOT, env=env, check=True)
        subprocess.run(["npm", "run", "preflight:built"], cwd=ROOT, env=env, check=True)
        variants[mode] = temporary / mode
        for folder in ["js", "css"]:
            shutil.copytree(ROOT / folder, variants[mode] / folder)

    web = (variants["web"] / "js/nc_bitwarden-main.mjs").read_text()
    native = (variants["native"] / "js/nc_bitwarden-main.mjs").read_text()
    assert "this.boundBridge" not in web and "this.boundBridge" in native, "Build feature isolation failed"
    assert "Persönliches Handy" in web and "Persönliches Handy" in native, "Current German catalog missing"
    package = temporary / "nc_bitwarden"
    package.mkdir()
    tracked = subprocess.check_output([
        "git", "ls-files", "-z", "--", "appinfo", "lib", "templates", "l10n", "img",
        "LICENSE", "README.md", "CHANGELOG.md", "composer.json",
    ], cwd=ROOT).decode().split("\0")
    for name in filter(None, tracked):
        source = ROOT / name
        assert source.is_file() and not source.is_symlink()
        target = package / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)

    def add_graph(mode, source_entry, target_entry):
        build = variants[mode]
        seen = set()

        def add(relative):
            if relative in seen:
                return
            seen.add(relative)
            source = build / relative
            assert source.is_file() and build.resolve() in source.resolve().parents
            target = package / relative.replace(source_entry, target_entry)
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                assert target.read_bytes() == source.read_bytes(), "Immutable asset collision"
            else:
                shutil.copy2(source, target)
            refs = MODULE_REFS.findall(source.read_text()) if source.suffix == ".mjs" else CSS_REFS.findall(source.read_text()) if source.suffix == ".css" else []
            for reference in refs:
                add(str((source.parent / reference).resolve().relative_to(build.resolve())))
            license_file = source.with_suffix(source.suffix + ".license")
            if source.suffix == ".mjs" and license_file.exists():
                add(str(license_file.relative_to(build)))

        add("js/" + source_entry + ".mjs")
        add("css/" + source_entry + ".css")

    add_graph("web", "nc_bitwarden-main", ENTRIES["WEB_ENTRY"])
    add_graph("native", "nc_bitwarden-main", ENTRIES["NATIVE_ENTRY"])
    add_graph("personal", "nc_bitwarden-main", ENTRIES["PERSONAL_NATIVE_ENTRY"])
    add_graph("web", "nc_bitwarden-settings", ENTRIES["SETTINGS_ENTRY"])
    add_graph("web", "nc_bitwarden-admin-settings", ENTRIES["ADMIN_ENTRY"])
    add_graph("web", "nc_bitwarden-native-update", ENTRIES["NATIVE_UPDATE_ENTRY"])
    files = {str(p.relative_to(package)): digest(p) for p in sorted(package.rglob("*")) if p.is_file()}
    assert all(not p.is_symlink() for p in package.rglob("*"))
    for source in package.glob("js/*.mjs"):
        assert all((source.parent / name).is_file() for name in MODULE_REFS.findall(source.read_text()))
        for reference in re.findall(r'''["']((?:js|css)/[^"']+\.(?:mjs|css))["']''', source.read_text()):
            assert (package / reference).is_file(), reference
    for source in package.glob("css/*.css"):
        assert all((source.parent / name).is_file() for name in CSS_REFS.findall(source.read_text()))
    for entry in ENTRIES.values():
        assert (package / "js" / (entry + ".mjs")).is_file()
        assert (package / "css" / (entry + ".css")).is_file()

    with ARCHIVE.open("wb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode="w") as tar:
            for name in files:
                source = package / name
                info = tar.gettarinfo(str(source), "nc_bitwarden/" + name)
                info.uid = info.gid = 33
                info.uname = info.gname = "www-data"
                info.mode = 0o644
                info.mtime = EPOCH
                with source.open("rb") as data:
                    tar.addfile(info, data)
    with tarfile.open(ARCHIVE) as tar:
        assert all(member.isfile() and member.mode == 0o644 for member in tar.getmembers())
        assert {member.name.removeprefix("nc_bitwarden/"): hashlib.sha256(tar.extractfile(member).read()).hexdigest() for member in tar.getmembers()} == files
    result = {"version": VERSION, "sourceCommit": COMMIT, "archive": ARCHIVE.name,
              "archiveSha256": digest(ARCHIVE), "bytes": ARCHIVE.stat().st_size,
              "entrypoints": ENTRIES, "files": files, "normalNativeIsolation": True, "personalNativeEntrySeparate": True,
              "relativeAssetGraphComplete": True, "tarManifestExact": True}
    (OUT / f"nc_bitwarden-{VERSION}.manifest.json").write_text(json.dumps(result, indent=2) + "\n")
    (OUT / (ARCHIVE.name + ".sha256")).write_text(result["archiveSha256"] + "  " + ARCHIVE.name + "\n")
    # Keep a usable source checkout after packaging, including the named PHP entries.
    for folder in ["js", "css"]:
        shutil.rmtree(ROOT / folder)
        shutil.copytree(variants["web"] / folder, ROOT / folder)
        for path in (package / folder).iterdir():
            shutil.copy2(path, ROOT / folder / path.name)
    print(json.dumps({key: value for key, value in result.items() if key != "files"}, indent=2))
