# Converts a document to PDF through a UNO load that names its UpdateDocMode, as the desktop does.
# `soffice --convert-to` passes none, which Writer reads as NO_UPDATE, so it never updates links on load.
#
# Usage: python3 uno-load.py PROFILE_DIR SRC DST UPDATE_DOC_MODE (a com.sun.star.document.UpdateDocMode name)
import subprocess
import sys
import time

import uno
from com.sun.star.beans import PropertyValue
from com.sun.star.connection import NoConnectException
from com.sun.star.lang import DisposedException

profile, src, dst, mode = sys.argv[1:5]
pipe = "bloop-uno-load"
office = subprocess.Popen(
    [
        "soffice",
        "--headless",
        "--norestore",
        "--nolockcheck",
        "--nodefault",
        "--nologo",
        f"-env:UserInstallation=file://{profile}",
        f"--accept=pipe,name={pipe};urp;",
    ]
)


def prop(name, value):
    p = PropertyValue()
    p.Name = name
    p.Value = value
    return p


local = uno.getComponentContext()
resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
ctx = None
for _ in range(240):
    try:
        ctx = resolver.resolve(f"uno:pipe,name={pipe};urp;StarOffice.ComponentContext")
        break
    except NoConnectException:
        time.sleep(0.5)
if ctx is None:
    office.kill()
    sys.exit("uno-load: soffice never accepted a connection")

desktop = ctx.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)
update = uno.getConstantByName(f"com.sun.star.document.UpdateDocMode.{mode}")
doc = desktop.loadComponentFromURL(
    uno.systemPathToFileUrl(src), "_blank", 0, (prop("Hidden", True), prop("UpdateDocMode", update))
)
doc.storeToURL(uno.systemPathToFileUrl(dst), (prop("FilterName", "writer_pdf_Export"),))
doc.close(True)
try:
    desktop.terminate()
except DisposedException:
    pass
sys.exit(office.wait(timeout=60))
