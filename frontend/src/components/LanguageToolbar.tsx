import React from 'react';

interface LanguageRailProps {
  selected: string;
  onSelect: (lang: string) => void;
}

const CLogo: React.FC<{ active: boolean }> = ({ active }) => (
  <svg viewBox="0 0 36 36" className="w-7 h-7 transition-transform duration-150 group-hover:scale-105" aria-hidden="true">
    <polygon
      points="18,2 32,10 32,26 18,34 4,26 4,10"
      fill={active ? '#00599C' : '#1f3a52'}
      stroke={active ? '#ffbf00' : '#4a6b82'}
      strokeWidth="1.5"
    />
    <polygon
      points="18,2 32,10 32,26 18,34"
      fill={active ? '#004482' : '#172c3f'}
      opacity="0.55"
    />
    <path
      d="M23.5 14.2A6.5 6.5 0 1 0 23.5 21.8"
      fill="none"
      stroke="#ffffff"
      strokeWidth="3.2"
      strokeLinecap="round"
    />
  </svg>
);

const CppLogo: React.FC<{ active: boolean }> = ({ active }) => (
  <svg viewBox="0 0 36 36" className="w-7 h-7 transition-transform duration-150 group-hover:scale-105" aria-hidden="true">
    <polygon
      points="18,2 32,10 32,26 18,34 4,26 4,10"
      fill={active ? '#00599C' : '#1f3a52'}
      stroke={active ? '#ffbf00' : '#4a6b82'}
      strokeWidth="1.5"
    />
    <polygon
      points="18,2 32,10 32,26 18,34"
      fill={active ? '#004482' : '#172c3f'}
      opacity="0.55"
    />
    <path
      d="M19 14.2A5.8 5.8 0 1 0 19 21.8"
      fill="none"
      stroke="#ffffff"
      strokeWidth="2.8"
      strokeLinecap="round"
    />
    <path d="M22.5 18h4M24.5 16v4M27.5 18h4M29.5 16v4" stroke="#e8f3ff" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

const JavaLogo: React.FC<{ active: boolean }> = ({ active }) => (
  <svg viewBox="0 0 36 36" className="w-7 h-7 transition-transform duration-150 group-hover:scale-105" aria-hidden="true">
    <path
      d="M15 12c-1.5-2 2-3.5 1-6M20.5 11.5c-1.2-1.8 1.8-3 0.8-5"
      fill="none"
      stroke={active ? '#f89820' : '#b87333'}
      strokeWidth="1.8"
      strokeLinecap="round"
    />
    <path
      d="M10 15h14v7a6 6 0 0 1-6 6h-2a6 6 0 0 1-6-6v-7z"
      fill={active ? '#5382a1' : '#354e60'}
      stroke={active ? '#ffbf00' : '#6c8da3'}
      strokeWidth="1.4"
    />
    <path
      d="M24 16.5h2.5a2.5 2.5 0 0 1 0 5H24"
      fill="none"
      stroke={active ? '#ffbf00' : '#6c8da3'}
      strokeWidth="1.6"
    />
    <path
      d="M8.5 30.5c5.5 1.4 13.5 1.4 19 0"
      fill="none"
      stroke={active ? '#f89820' : '#b87333'}
      strokeWidth="2"
      strokeLinecap="round"
    />
  </svg>
);

const ITEMS = [
  { id: 'c', label: 'C', title: 'C Language (GCC)', Logo: CLogo },
  { id: 'cpp', label: 'C++', title: 'C++ Language (G++)', Logo: CppLogo },
  { id: 'java', label: 'Java', title: 'Java Language (JDK)', Logo: JavaLogo },
] as const;

export const LanguageToolbar: React.FC<LanguageRailProps> = ({ selected, onSelect }) => {
  return (
    <aside
      aria-label="Language Selector"
      className="w-16 bg-steam-surface/95 border border-steam-border rounded-lg flex flex-col items-center py-2.5 gap-2 shrink-0 shadow-inner"
    >
      <span className="text-[9px] font-mono uppercase tracking-widest text-steam-muted pb-1 border-b border-steam-border/70 w-10 text-center">
        Lang
      </span>
      {ITEMS.map(({ id, label, title, Logo }) => {
        const active = selected === id;
        return (
          <button
            key={id}
            type="button"
            title={title}
            aria-label={label}
            aria-pressed={active}
            onClick={() => onSelect(id)}
            className={`group relative w-12 py-2 rounded-md flex flex-col items-center justify-center gap-1 transition-all ${
              active
                ? 'bg-steam-bg border border-steam-copper/80 shadow-[0_0_12px_rgba(255,191,0,0.16)] text-steam-amber'
                : 'border border-transparent text-steam-muted hover:text-steam-text hover:bg-steam-panel/80'
            }`}
          >
            {active && (
              <span className="absolute -left-[5px] top-2 bottom-2 w-1 rounded-r bg-steam-amber shadow-[0_0_8px_#ffbf00]" />
            )}
            <Logo active={active} />
            <span className="text-[10px] font-mono font-semibold tracking-tight">{label}</span>
          </button>
        );
      })}
    </aside>
  );
};
