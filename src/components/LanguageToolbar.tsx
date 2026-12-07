import React from 'react';

interface LanguageRailProps {
  selected: string;
  onSelect: (lang: string) => void;
}

const CLogo: React.FC<{ active: boolean }> = ({ active }) => (
  <svg viewBox="0 0 32 32" className="w-5 h-5 transition-transform duration-150 group-hover:scale-105" aria-hidden="true">
    <polygon
      points="16,2 28,9 28,23 16,30 4,23 4,9"
      fill={active ? '#2a1f14' : '#1a1510'}
      stroke={active ? '#d49a6a' : '#4a3520'}
      strokeWidth="1.5"
    />
    <path
      d="M20.5 12.2A5.5 5.5 0 1 0 20.5 19.8"
      fill="none"
      stroke={active ? '#e8d5b7' : '#a8927b'}
      strokeWidth="2.6"
      strokeLinecap="round"
    />
  </svg>
);

const CppLogo: React.FC<{ active: boolean }> = ({ active }) => (
  <svg viewBox="0 0 32 32" className="w-5 h-5 transition-transform duration-150 group-hover:scale-105" aria-hidden="true">
    <polygon
      points="16,2 28,9 28,23 16,30 4,23 4,9"
      fill={active ? '#2a1f14' : '#1a1510'}
      stroke={active ? '#d49a6a' : '#4a3520'}
      strokeWidth="1.5"
    />
    <path
      d="M16.6 12.4A4.8 4.8 0 1 0 16.6 19.6"
      fill="none"
      stroke={active ? '#e8d5b7' : '#a8927b'}
      strokeWidth="2.4"
      strokeLinecap="round"
    />
    <path
      d="M19.6 16h3.2M21.2 14.4v3.2M24 16h3.2M25.6 14.4v3.2"
      stroke={active ? '#d49a6a' : '#b87333'}
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
);

const JavaLogo: React.FC<{ active: boolean }> = ({ active }) => (
  <svg viewBox="0 0 32 32" className="w-5 h-5 transition-transform duration-150 group-hover:scale-105" aria-hidden="true">
    <path
      d="M13.5 10.5c-1.2-1.8 1.6-3 0.8-5M18 10c-1-1.5 1.4-2.6 0.6-4.4"
      fill="none"
      stroke={active ? '#d49a6a' : '#b87333'}
      strokeWidth="1.6"
      strokeLinecap="round"
    />
    <path
      d="M9 13.5h12.5v6a5 5 0 0 1-5 5H14a5 5 0 0 1-5-5v-6z"
      fill={active ? '#2a1f14' : '#1a1510'}
      stroke={active ? '#e8d5b7' : '#a8927b'}
      strokeWidth="1.5"
    />
    <path
      d="M21.5 14.8h2a2.1 2.1 0 0 1 0 4.2h-2"
      fill="none"
      stroke={active ? '#e8d5b7' : '#a8927b'}
      strokeWidth="1.5"
    />
    <path
      d="M7.5 27.2c4.8 1.2 11.8 1.2 16.5 0"
      fill="none"
      stroke={active ? '#cd7f32' : '#4a3520'}
      strokeWidth="1.8"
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
      className="w-full lg:w-[58px] bg-steam-surface border border-steam-border rounded-lg flex flex-row lg:flex-col items-center justify-between lg:justify-start py-1.5 px-3 lg:px-0 lg:py-2.5 gap-2 shrink-0"
    >
      <span className="text-[11px] font-mono text-steam-muted lg:pb-1.5 lg:border-b border-steam-border lg:w-9 text-center shrink-0">
        Lang
      </span>
      <div className="flex flex-row lg:flex-col items-center gap-1.5 lg:gap-2">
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
              className={`group relative w-14 sm:w-16 lg:w-11 py-1.5 rounded-md flex flex-col items-center justify-center gap-1 whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-steam-amber ${
                active
                  ? 'bg-steam-bg border border-steam-copper text-steam-amber'
                  : 'border border-transparent text-steam-muted hover:text-steam-text hover:bg-steam-panel hover:border-steam-border/80'
              }`}
            >
              {active && (
                <>
                  <span
                    aria-hidden="true"
                    className="hidden lg:block absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r bg-steam-amber"
                  />
                  <span
                    aria-hidden="true"
                    className="lg:hidden absolute left-2 right-2 bottom-0 h-[2px] rounded-t bg-steam-amber"
                  />
                </>
              )}
              <Logo active={active} />
              <span className="text-[11px] font-mono font-medium tracking-tight">{label}</span>
            </button>
          );
        })}
      </div>
    </aside>
  );
};
