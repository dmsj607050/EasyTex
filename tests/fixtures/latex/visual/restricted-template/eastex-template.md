# Template profile — Restricted Conference Template

The following JSON block is read by EasyTex (source: eastex-template.md). It is a project file and is never compiled.

```json
{
  "name": "Restricted Conference Template (top-only, no starred floats)",
  "allowedPlacements": ["t"],
  "allowPlacementChange": true,
  "allowStar": false,
  "allowAnchorMove": true,
  "allowCenteringChange": false,
  "allowWidthChange": false,
  "allowTableEdit": true,
  "notes": [
    "Only top-placed floats [t] are permitted by this template.",
    "Starred full-width figure*/table* environments are not allowed.",
    "Figure width and centering are fixed by the template; edit them in source after checking the journal guide."
  ]
}
```
