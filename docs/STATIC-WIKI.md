# Azure DevOps Wiki demos

Choose [MVP (9 sections, 36 pages)](STATIC-WIKI-MVP.md) or
[Full (19 sections, 298 pages)](STATIC-WIKI-FULL.md). Both can coexist under
**Overview > Wiki** in the same Azure DevOps Services project. These are manual
demo tools, separate from the application's [opt-in Living Wiki publisher](DEPLOYMENT.md#living-wiki).
The publisher uses its own dedicated root and does not take ownership of these demo placeholders.

The UTF-8 Markdown trees are also the script inputs. Keep the fenced `text`
block, four-column indentation and one entry per line. 📚 root, 📁 section,
🟢 intended for generation, 🟡 human review, 🔗 Web App entry. The icons
appear in page headings, not sidebar names. ADO uses parent pages as folders.
Each entry creates one page with just a heading and portal link. `[Version]`
becomes a single `Version` placeholder, not a live source lookup. `CI/CD`
becomes `CI-CD` to avoid introducing another nesting level.

## Preview locally

From the repository root in PowerShell, no sign-in required:

```powershell
.\scripts\New-WikiMvp.ps1
.\scripts\New-WikiFull.ps1
```

## Create a demo

Install Azure CLI and sign in to the intended organization’s tenant with
permission to contribute Wiki pages. Both scripts default to
`https://dev.azure.com/bardydx/Devops`. Override with `-Organization` and
`-Project` if needed. Run only the layout you want.

```powershell
az login --allow-no-subscriptions
.\scripts\New-WikiMvp.ps1 -Apply -CreateWiki
# Alternatively, or alongside the MVP:
.\scripts\New-WikiFull.ps1 -Apply -CreateWiki
```

`-Apply` writes pages. `-CreateWiki` additionally permits provisioning a missing
project Wiki (requires creation permissions). It never creates a project or
targets a code Wiki. Existing content is skipped; missing children are added.
Each apply checks the numbered sections under the selected demo root and
reorders them ascending (01–09 or 01–19). Rerun the same command to repair
a reversed layout without deleting pages. Nested pages are not reordered.
Writes are sequential, one Wiki revision per new page. If interrupted, rerun
to resume. Use a demo project and check the root names before applying.

The default link, `http://127.0.0.1:8080/`, opens the **reader's own machine**.
Start DynamicWiki and sign in locally first. Never publish the private
administrator link. For a shared deployment, add
`-PortalUrl 'https://wiki.example.org/'` when creating pages. Existing links
are not rewritten. All links lead to the same portal; the demo does not
implement search, AI, or other Web App features.
