'use client';

import {useMemo, useState} from 'react';
import {Check, Copy, Download, FileCode2} from 'lucide-react';
import {generateIsaCHeader} from '@/lib/isa/spec-markdown';
import {getM2FirmwareFiles} from '@/lib/firmware/ch32v003-vm';

function downloadText(filename: string, content: string) {
  const blob = new Blob([content], {type: 'text/plain;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function FirmwareViewerM2() {
  const files = useMemo(() => getM2FirmwareFiles(generateIsaCHeader()), []);
  const [selectedPath, setSelectedPath] = useState<string>(files[1].path); // vm.c default
  const [copied, setCopied] = useState<boolean>(false);

  const activeFile = useMemo(
    () => files.find((f) => f.path === selectedPath) ?? files[0],
    [files, selectedPath],
  );

  const handleCopy = async () => {
    await navigator.clipboard.writeText(activeFile.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <section id="firmware-m2" className="space-y-4">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            03. CH32V003 バイトコードVM ファームウェアソース (ch32v003fun)
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            動的メモリ確保なし・10KB Flash (0x08000800) 収容設計の完全Cソース一式と自己テストコードです。
          </p>
        </div>

        <button
          type="button"
          onClick={() => downloadText(activeFile.path, activeFile.content)}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{activeFile.path} を保存</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
          {files.map((file) => {
            const active = file.path === activeFile.path;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                  active ? 'bg-slate-900 text-white' : 'bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold">{file.path}</span>
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      active ? 'text-slate-300' : 'text-slate-400'
                    }`}
                  >
                    {file.content.split('\n').length} 行
                  </span>
                </div>
                <p
                  className={`mt-1 text-xs line-clamp-2 ${
                    active ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  {file.description}
                </p>
              </button>
            );
          })}
        </div>

        <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <FileCode2 className="h-4 w-4 text-slate-600" aria-hidden="true" />
              <span className="font-mono text-xs font-semibold text-slate-900">
                {activeFile.title}
              </span>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer whitespace-nowrap shrink-0"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copied ? 'コピー完了' : 'ソースをコピー'}</span>
            </button>
          </div>
          <pre className="max-h-[480px] overflow-auto p-4 font-mono text-xs leading-relaxed text-slate-800">
            {activeFile.content}
          </pre>
        </div>
      </div>
    </section>
  );
}
