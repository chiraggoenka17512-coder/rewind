import { useEffect, useState } from 'react';
import { Eye, FileCode2, FolderOpen, RefreshCw } from 'lucide-react';
import type { KernelSnapshot, WorkspaceFileEntry } from '../../server/types';
import { apiFetchJson } from '../utils/apiFetch';

interface WorkspaceInspectorSidebarProps {
  snapshot: KernelSnapshot | null;
}

export function WorkspaceInspectorSidebar({ snapshot }: WorkspaceInspectorSidebarProps) {
  const [files, setFiles] = useState<WorkspaceFileEntry[]>(snapshot?.workspaceFiles ?? []);
  const [selectedPath, setSelectedPath] = useState<string>('src/pricing.ts');
  const [viewMode, setViewMode] = useState<'code' | 'preview'>('code');
  const [previewNonce, setPreviewNonce] = useState(0);

  const fetchFiles = async () => {
    try {
      const res = await apiFetchJson<{ files: WorkspaceFileEntry[] }>('/api/workspace/files');
      if (Array.isArray(res.files)) {
        setFiles(res.files);
      }
    } catch {
      // Fallback to SSE snapshot
    }
  };

  useEffect(() => {
    if (snapshot?.workspaceFiles) {
      setFiles(snapshot.workspaceFiles);
      setPreviewNonce((n) => n + 1);
    }
  }, [snapshot?.workspaceFiles]);

  useEffect(() => {
    void fetchFiles();
  }, []);

  const selectedFile =
    files.find((f) => f.path === selectedPath) ??
    files.find((f) => f.path === 'src/pricing.ts') ??
    files[0];

  const hasIndexHtml = files.some((f) => f.path === 'index.html');

  return (
    <aside className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] flex flex-col overflow-hidden">
      <div className="px-5 py-3.5 border-b border-[#C3E4F2]/[0.12] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#F4F8FF]">
          <FolderOpen className="w-4 h-4 text-[#94A3B8]" />
          <span>Workspace Files ({files.length})</span>
        </div>

        <div className="flex items-center gap-2">
          {hasIndexHtml && (
            <button
              type="button"
              onClick={() => setViewMode((m) => (m === 'code' ? 'preview' : 'code'))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#C3E4F2]/[0.16] bg-[#04060A]/70 text-sm text-[#F4F8FF] hover:border-[#C3E4F2]/40 cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>{viewMode === 'code' ? 'Preview' : 'Code'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void fetchFiles()}
            aria-label="Refresh workspace files"
            className="p-1.5 text-[#94A3B8] hover:text-white cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* File Tree */}
      <div className="max-h-56 overflow-y-auto divide-y divide-[#C3E4F2]/[0.08] border-b border-[#C3E4F2]/[0.12]">
        {files.map((file) => {
          const active = selectedFile?.path === file.path;
          return (
            <button
              key={file.path}
              type="button"
              onClick={() => {
                setSelectedPath(file.path);
                setViewMode('code');
              }}
              className={`w-full px-5 py-2.5 flex items-center justify-between gap-3 text-left font-mono text-sm transition-colors cursor-pointer ${
                active
                  ? 'bg-[#04060A]/90 text-[#F4F8FF] font-semibold'
                  : 'text-[#CBD5E1] hover:bg-[#04060A]/45'
              }`}
            >
              <span className="inline-flex items-center gap-2 truncate">
                <FileCode2 className="w-4 h-4 text-[#94A3B8] shrink-0" />
                <span className="truncate">{file.path}</span>
              </span>
              <span className="text-sm text-[#94A3B8] tabular-nums shrink-0">
                {file.sizeBytes}B
              </span>
            </button>
          );
        })}
      </div>

      {/* File Content / Safe Preview */}
      {viewMode === 'preview' && hasIndexHtml ? (
        <div className="bg-white">
          <iframe
            key={previewNonce}
            title="Live Workspace Preview"
            src={`/api/workspace/preview/index.html?v=${previewNonce}`}
            sandbox="allow-scripts allow-forms"
            className="w-full h-72 border-0"
          />
        </div>
      ) : (
        <div className="p-5 bg-[#04060A]/85 max-h-80 overflow-auto">
          {selectedFile ? (
            <>
              <div className="font-mono text-sm text-[#94A3B8] mb-2">
                {selectedFile.path} · {selectedFile.sizeBytes}B
              </div>
              <pre className="font-mono text-sm leading-relaxed text-[#CBD5E1] whitespace-pre-wrap break-all m-0">
                {selectedFile.content}
              </pre>
            </>
          ) : (
            <div className="text-sm text-[#94A3B8]">No files found</div>
          )}
        </div>
      )}
    </aside>
  );
}
