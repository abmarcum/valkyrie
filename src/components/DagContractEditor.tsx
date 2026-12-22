"use client";

import React, { useState } from "react";

export interface EditableContractFile {
  path: string;
  description: string;
  role: "config" | "types" | "schema" | "service" | "handler" | "ui" | "test" | "infra" | "docs";
  dependsOn: string[];
  exports: string[];
  satisfies?: string[];
}

export function DagContractEditor({
  projectId,
  initialModuleName,
  initialSharedContracts,
  initialFiles,
  onSaved,
  onError,
}: {
  projectId: string;
  initialModuleName: string;
  initialSharedContracts: string;
  initialFiles: EditableContractFile[];
  onSaved: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [moduleName, setModuleName] = useState(initialModuleName);
  const [files, setFiles] = useState<EditableContractFile[]>(initialFiles);
  const [newPath, setNewPath] = useState("");
  const [newRole, setNewRole] = useState<EditableContractFile["role"]>("service");
  const [newDesc, setNewDesc] = useState("");
  const [saving, setSaving] = useState(false);

  const handleAddModule = () => {
    const clean = newPath.trim();
    if (!clean) return;
    if (files.some((f) => f.path === clean)) {
      onError(`File '${clean}' already exists in contract.`);
      return;
    }
    setFiles((prev) => [
      ...prev,
      {
        path: clean,
        description: newDesc.trim() || `Module ${clean}`,
        role: newRole,
        dependsOn: [],
        exports: [],
        satisfies: [],
      },
    ]);
    setNewPath("");
    setNewDesc("");
  };

  const handleRemove = (targetPath: string) => {
    setFiles((prev) =>
      prev
        .filter((f) => f.path !== targetPath)
        .map((f) => ({ ...f, dependsOn: f.dependsOn.filter((d) => d !== targetPath) }))
    );
  };

  const handleUpdate = (idx: number, patch: Partial<EditableContractFile>) => {
    setFiles((prev) => prev.map((f, i) => (i === idx ? { ...f, ...patch } : f)));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/contract`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          moduleName,
          sharedContracts: initialSharedContracts,
          files,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        await onSaved();
      } else {
        onError(data.error || "Failed to save DAG contract.");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <label className="text-xs font-medium text-[#6E6E73]">Module Name:</label>
          <input
            type="text"
            value={moduleName}
            onChange={(e) => setModuleName(e.target.value)}
            className="bg-[#FAFAFC] border border-[#D2D2D7] rounded-xl px-3 py-1.5 text-xs font-mono"
          />
        </div>
        <button
          type="button"
          disabled={saving || files.length === 0}
          onClick={handleSave}
          className="px-4 py-2 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
        >
          {saving ? "Rebuilding Waves…" : "Save DAG & Recalculate Waves"}
        </button>
      </div>

      {/* Add Module Row */}
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-3 rounded-2xl bg-[#FAFAFC] border border-black/[0.06]">
        <input
          type="text"
          value={newPath}
          onChange={(e) => setNewPath(e.target.value)}
          placeholder="src/services/audit.ts"
          className="sm:col-span-4 bg-white border border-[#D2D2D7] rounded-xl px-3 py-1.5 text-xs font-mono"
        />
        <select
          value={newRole}
          onChange={(e) => setNewRole(e.target.value as EditableContractFile["role"])}
          className="sm:col-span-2 bg-white border border-[#D2D2D7] rounded-xl px-2 py-1.5 text-xs"
        >
          <option value="config">config</option>
          <option value="types">types</option>
          <option value="schema">schema</option>
          <option value="service">service</option>
          <option value="handler">handler</option>
          <option value="ui">ui</option>
          <option value="test">test</option>
          <option value="infra">infra</option>
        </select>
        <input
          type="text"
          value={newDesc}
          onChange={(e) => setNewDesc(e.target.value)}
          placeholder="Responsibility description"
          className="sm:col-span-4 bg-white border border-[#D2D2D7] rounded-xl px-3 py-1.5 text-xs"
        />
        <button
          type="button"
          onClick={handleAddModule}
          className="sm:col-span-2 px-3 py-1.5 rounded-xl bg-[#1D1D1F] text-white text-xs font-medium cursor-pointer"
        >
          + Add File
        </button>
      </div>

      {/* Module List */}
      <div className="space-y-2 max-h-96 overflow-y-auto custom-scrollbar pr-1">
        {files.map((f, idx) => (
          <div
            key={`${f.path}-${idx}`}
            className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center p-3 rounded-2xl bg-[#FAFAFC] border border-black/[0.06] text-xs"
          >
            <span className="sm:col-span-3 font-mono font-semibold text-[#1D1D1F] truncate">
              {f.path}
            </span>
            <select
              value={f.role}
              onChange={(e) =>
                handleUpdate(idx, { role: e.target.value as EditableContractFile["role"] })
              }
              className="sm:col-span-2 bg-white border border-[#D2D2D7] rounded-lg px-2 py-1 text-xs"
            >
              <option value="config">config</option>
              <option value="types">types</option>
              <option value="schema">schema</option>
              <option value="service">service</option>
              <option value="handler">handler</option>
              <option value="ui">ui</option>
              <option value="test">test</option>
              <option value="infra">infra</option>
            </select>
            <input
              type="text"
              value={f.description}
              onChange={(e) => handleUpdate(idx, { description: e.target.value })}
              className="sm:col-span-4 bg-white border border-[#D2D2D7] rounded-lg px-2.5 py-1 text-xs"
            />
            <input
              type="text"
              value={(f.satisfies || []).join(", ")}
              onChange={(e) =>
                handleUpdate(idx, {
                  satisfies: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
              placeholder="FR-001, SEC-001"
              className="sm:col-span-2 bg-white border border-[#D2D2D7] rounded-lg px-2 py-1 text-[11px] font-mono"
            />
            <button
              type="button"
              onClick={() => handleRemove(f.path)}
              className="sm:col-span-1 text-red-600 hover:underline text-right cursor-pointer"
            >
              Remove
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
