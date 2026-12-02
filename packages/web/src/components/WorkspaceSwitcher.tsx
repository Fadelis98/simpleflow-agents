import { useState } from "react";
import type { WorkspaceRecord } from "@simpleflow/core/contracts";

interface WorkspaceSwitcherProps {
  workspaces: WorkspaceRecord[];
  activeWorkspaceId: string | null;
  fallbackCwd: string;
  onSelectWorkspace: (workspaceId: string) => void;
  onRegisterWorkspace: (path: string) => Promise<void>;
}

export function WorkspaceSwitcher({
  workspaces,
  activeWorkspaceId,
  fallbackCwd,
  onSelectWorkspace,
  onRegisterWorkspace,
}: WorkspaceSwitcherProps) {
  const [adding, setAdding] = useState(false);
  const [pathInput, setPathInput] = useState("");
  const [busy, setBusy] = useState(false);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pathInput.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await onRegisterWorkspace(trimmed);
      setPathInput("");
      setAdding(false);
    } finally {
      setBusy(false);
    }
  };

  if (adding) {
    return (
      <form onSubmit={(e) => void handleAdd(e)} style={{ display: "flex", alignItems: "center", gap: 4 }}>
        <input
          autoFocus
          className="mono"
          style={{ width: 210, fontSize: "0.74rem", padding: "3px 8px" }}
          placeholder="/abs/path/to/repo"
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
        />
        <button type="submit" className="btn btn-sm" disabled={busy || !pathInput.trim()}>
          Add
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdding(false)}>
          ✕
        </button>
      </form>
    );
  }

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
      <select
        aria-label="Active Workspace"
        className="sf-cwd-pill"
        style={{ cursor: "pointer", maxWidth: 220 }}
        value={activeWorkspaceId ?? ""}
        onChange={(e) => {
          if (e.target.value) onSelectWorkspace(e.target.value);
        }}
        title={workspaces.find((w) => w.id === activeWorkspaceId)?.path ?? fallbackCwd}
      >
        {workspaces.length === 0 ? (
          <option value="">{fallbackCwd}</option>
        ) : (
          workspaces.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.name}
            </option>
          ))
        )}
      </select>
      <button
        type="button"
        className="sf-icon-btn"
        title="Register another local repository workspace"
        onClick={() => setAdding(true)}
      >
        +
      </button>
    </div>
  );
}
