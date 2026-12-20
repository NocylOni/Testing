"""Work around a buildozer 1.6 bug (used by the CI workflow).

Buildozer installs the newest build-tools listed by sdkmanager, including
release candidates such as "38.0.0-rc1". It then asks for them as
"38.0.0rc1" (packaging's normalised form), which sdkmanager can't find, and
the build dies with "Aidl not found". This patch makes buildozer ignore
pre-release build-tools. It's idempotent and does nothing if the code has
changed upstream.
"""
import importlib.util
import pathlib
import sys

# Locate the file without importing buildozer (and its dependencies).
spec = importlib.util.find_spec("buildozer")
path = pathlib.Path(list(spec.submodule_search_locations)[0]) / "targets" / "android.py"
src = path.read_text()
old = "            build_tools_versions.append(parse(version))\n"
new = ("            if not parse(version).is_prerelease:  # patched by DrumLight\n"
       "                build_tools_versions.append(parse(version))\n")
if "patched by DrumLight" in src:
    print("buildozer already patched")
elif old in src:
    path.write_text(src.replace(old, new, 1))
    print("patched", path)
else:
    print("buildozer code changed; patch not applied", file=sys.stderr)
