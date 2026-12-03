import type { AnalyzeResponse, ExecuteResponse, Language } from '../types';

const API_ROOT = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
const API_BASE = API_ROOT ? `${API_ROOT}/api` : '/api';

export async function analyzeCode(language: string, code: string): Promise<AnalyzeResponse> {
  const res = await fetch(`${API_BASE}/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language, code }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Unknown error' }));
    throw new Error(err.detail || 'Analysis failed');
  }
  return res.json();
}

export async function executeCode(language: string, code: string, stdin: string): Promise<ExecuteResponse> {
  const res = await fetch(`${API_BASE}/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language, code, stdin }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: 'Unknown error' }));
    throw new Error(err.detail || 'Execution failed');
  }
  return res.json();
}

export async function getLanguages(): Promise<Language[]> {
  const res = await fetch(`${API_BASE}/languages`);
  if (!res.ok) throw new Error('Failed to fetch languages');
  const data = await res.json();
  return data.languages;
}

export async function getEnvironment(): Promise<any> {
  const res = await fetch(`${API_BASE}/environment`);
  if (!res.ok) throw new Error('Failed to fetch environment');
  return res.json();
}
