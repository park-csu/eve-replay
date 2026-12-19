"""Load the built DLL against OBS's runtime without modifying the installed plugins."""

import ctypes
import os
import sys
from pathlib import Path

with os.add_dll_directory(os.environ["EVE_OBS_BIN"]):
    plugin = ctypes.WinDLL(str(Path(sys.argv[1]).resolve()))
    plugin.obs_module_name.restype = ctypes.c_char_p
    assert plugin.obs_module_name() == b"EVE Fight Recorder"
    assert plugin.obs_module_ver() >> 24 == 33
    print(f"Loaded {plugin.obs_module_name().decode()} for OBS {plugin.obs_module_ver():#x}")
