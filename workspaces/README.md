# workspaces

This folder is for **your own, private** SystemScope configs. Everything in it except this README is ignored by git, so nothing you put here can be committed by accident.

Use it when you want to map a project without adding files to that project's repository:

```
workspaces/
└─ my-app/
   ├─ systemscope.yaml         # project.root points at the real code, e.g. ../../../my-app
   ├─ systemscope.layout.json  # node positions (written by the UI)
   └─ .env                     # secrets for this workspace (never committed)
```

Then open it with:

```bash
pnpm ss serve workspaces/my-app
```

Inside `systemscope.yaml`, set `project.root` to the path of the code you are mapping, so scanning, drift checks and `file:line` links point at the right files.
