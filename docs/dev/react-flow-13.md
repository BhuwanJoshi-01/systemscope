# Notes on React Flow 13

SystemScope's map uses `@xyflow/react` **13.0.3**, pinned to an exact version. Version 13 is recent, and most tutorials (and most AI-generated code) still show the version 12 API. These are the differences that matter in this codebase, checked against the package's type definitions.

## Changes

- **Change handlers receive a changeset object**, not an array. `onNodesChange` takes a `NodeChangeset` (and `onEdgesChange` an `EdgeChangeset`). `useNodesState` / `useEdgesState` still work and handle this for you.
- **The single `useStore` hook is gone.** Use the focused stores: `useNodesStore`, `useEdgesStore`, `useViewportStore`, plus `useNode(id)` / `useInternalNode(id)` to subscribe to one node. The store API is `useReactFlowStoreApi()`.
- **Styles live in `@layer xyflow`.** Declare the layer order before importing them, or React Flow's styles override Tailwind utilities:

  ```css
  @layer theme, base, xyflow, components, utilities;
  @import "tailwindcss";
  @import "@xyflow/react/dist/style.css";
  ```

- **Colours follow `light-dark()`** and the stylesheet sets `color-scheme: light dark`. The old `colorMode` prop is gone: pass `forceColorMode="dark" | "light"` to pin the canvas to our theme, otherwise controls follow the system setting.
- `ReactFlow` is both the default and a named export. `Background`, `Controls`, `MiniMap`, `Panel`, `Handle`, `BaseEdge` and `EdgeLabelRenderer` are unchanged.

## Performance rules we follow

- `nodeTypes` and `edgeTypes` are defined at module scope, never inside a component.
- Node card components are memoised and have a fixed size, so layout never waits on measuring.
- Live data (health, latency) lives in our own stores keyed by node id, not in `node.data`. A test run then never re-creates the node array.
- `onlyRenderVisibleElements` is turned on for large maps.
