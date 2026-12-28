'use client';

import { useRouter } from 'next/navigation';

export default function WorkspacePreference({ name, label, value, options }: {
  name: string; label: string; value: string; options: { value: string; label: string }[];
}) {
  const router = useRouter();
  return (
    <label className="workspace-preference">
      <span>{label}</span>
      <select className="form-control" name={name} aria-label={label} value={value} onChange={(event) => {
        const url = new URL(window.location.href);
        if (event.target.value) url.searchParams.set(name, event.target.value);
        else url.searchParams.delete(name);
        router.replace(url.pathname + url.search, { scroll: false });
      }}>
        {options.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
      </select>
    </label>
  );
}
