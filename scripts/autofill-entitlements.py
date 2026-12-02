"""Validate an Apple profile and emit the minimal signing entitlements."""
import datetime
import fnmatch
import plistlib
import sys

with open(sys.argv[1], "rb") as source:
    profile = plistlib.load(source)
bundle = sys.argv[2]
team = "766AAB7D34"
group = team + ".com.max.keykeep.autofill"
ent = profile["Entitlements"]
capability = "com.apple.developer.authentication-services.autofill-credential-provider"
app_id = team + "." + bundle
if (profile["ExpirationDate"] <= datetime.datetime.utcnow()
        or team not in profile["TeamIdentifier"]
        or not fnmatch.fnmatchcase(app_id, ent.get("com.apple.application-identifier", ""))
        or ent.get(capability) is not True
        or not any(fnmatch.fnmatchcase(group, x) for x in ent.get("com.apple.security.application-groups", ()))):
    sys.exit("Профиль Apple не разрешает AutoFill и общую группу для " + bundle)
result = {capability: True, "com.apple.application-identifier": app_id,
          "com.apple.developer.team-identifier": team, "com.apple.security.application-groups": [group]}
if bundle.endswith(".autofill"):
    result["com.apple.security.app-sandbox"] = True
plistlib.dump(result, sys.stdout.buffer)
