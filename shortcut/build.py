#!/usr/bin/env python3
"""Build "Save to SSaved.shortcut": share screenshots from Photos -> upload each to the
Worker's POST /s/<collection>/add -> delete the ones that landed.

The write key is NOT in the file: an import question asks for it when the shortcut is added.
Run, then sign:  shortcuts sign --mode people-who-know-me -i unsigned.shortcut -o "Save to SSaved.shortcut"
"""
import plistlib, uuid, pathlib

URL = "https://ssaved.nnnephirale.workers.dev/s/seasontwo/add"
U = lambda: str(uuid.uuid4()).upper()
OBJ = "￼"

def var(name):   return {"Value": {"Type": "Variable", "VariableName": name}, "WFSerializationType": "WFTextTokenAttachment"}
def out(uid, name): return {"Value": {"OutputUUID": uid, "Type": "ActionOutput", "OutputName": name}, "WFSerializationType": "WFTextTokenAttachment"}
def text(s, attach=None):
    return {"Value": {"string": s, "attachmentsByRange": attach or {}}, "WFSerializationType": "WFTextTokenString"}
def act(ident, **params): return {"WFWorkflowActionIdentifier": "is.workflow.actions." + ident, "WFWorkflowActionParameters": params}
def cond_input(attachment): return {"Type": "Variable", "Variable": attachment}

key_uid, url_uid, val_uid, count_uid = U(), U(), U(), U()
rep, if1, if2 = U(), U(), U()

actions = [
    # 0: the write key, filled in by the import question
    act("gettext", WFTextActionText="", UUID=key_uid),
    act("repeat.each", GroupingIdentifier=rep, WFControlFlowMode=0,
        WFInput={"Value": {"Type": "ExtensionInput"}, "WFSerializationType": "WFTextTokenAttachment"}),
      act("downloadurl", UUID=url_uid, WFURL=URL, WFHTTPMethod="POST", WFHTTPBodyType="File",
          WFRequestVariable=var("Repeat Item"), ShowHeaders=True,
          WFHTTPHeaders={"Value": {"WFDictionaryFieldValueItems": [{
              "WFItemType": 0,
              "WFKey": text("Authorization"),
              "WFValue": text("Bearer " + OBJ, {"{7, 1}": {"OutputUUID": key_uid, "Type": "ActionOutput", "OutputName": "Text"}}),
          }]}, "WFSerializationType": "WFDictionaryFieldValue"}),
      act("getvalueforkey", UUID=val_uid, WFDictionaryKey="id", WFInput=out(url_uid, "Contents of URL")),
      act("conditional", GroupingIdentifier=if1, WFControlFlowMode=0, WFCondition=100,
          WFInput=cond_input(out(val_uid, "Dictionary Value"))),
        act("appendvariable", WFVariableName="Uploaded", WFInput=var("Repeat Item")),
      act("conditional", GroupingIdentifier=if1, WFControlFlowMode=1),
        act("notification", WFNotificationActionTitle="SSaved",
            WFNotificationActionBody="One screenshot didn't upload, so it was kept."),
      act("conditional", GroupingIdentifier=if1, WFControlFlowMode=2),
    act("repeat.each", GroupingIdentifier=rep, WFControlFlowMode=2),
    act("conditional", GroupingIdentifier=if2, WFControlFlowMode=0, WFCondition=100,
        WFInput=cond_input(var("Uploaded"))),
      act("count", UUID=count_uid, WFCountType="Items", Input=var("Uploaded")),
      act("deletephotos", photos=var("Uploaded")),
      act("notification", WFNotificationActionTitle="SSaved",
          WFNotificationActionBody=text(OBJ + " saved and removed from Photos",
              {"{0, 1}": {"OutputUUID": count_uid, "Type": "ActionOutput", "OutputName": "Count"}})),
    act("conditional", GroupingIdentifier=if2, WFControlFlowMode=2),
]

wf = {
    "WFWorkflowClientVersion": "2605.0.5",
    "WFWorkflowMinimumClientVersion": 900,
    "WFWorkflowMinimumClientVersionString": "900",
    "WFWorkflowIcon": {"WFWorkflowIconStartColor": 255, "WFWorkflowIconGlyphNumber": 59511},
    "WFWorkflowTypes": ["ActionExtension"],
    "WFWorkflowInputContentItemClasses": ["WFImageContentItem", "WFPhotoMediaContentItem"],
    "WFWorkflowHasShortcutInputVariables": True,
    "WFWorkflowOutputContentItemClasses": [],
    "WFWorkflowImportQuestions": [{
        "ActionIndex": 0, "Category": "Parameter", "ParameterKey": "WFTextActionText",
        "DefaultValue": "", "Text": "Paste your SSaved write key",
    }],
    "WFWorkflowActions": actions,
}
here = pathlib.Path(__file__).parent
with open(here / "unsigned.shortcut", "wb") as f:
    plistlib.dump(wf, f, fmt=plistlib.FMT_BINARY)
print("wrote unsigned.shortcut")
