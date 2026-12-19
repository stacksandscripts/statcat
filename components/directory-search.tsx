import Link from 'next/link';
import type { ReactNode } from 'react';

export function DirectorySearch({
  action,
  label,
  placeholder,
  query,
  clearHref,
  children,
}: {
  action: string;
  label: string;
  placeholder: string;
  query: string;
  clearHref: string;
  children?: ReactNode;
}) {
  return (
    <form action={action} method="get" aria-label={label} className="search-form directory-search">
      {children}
      <div className="search-bar">
        <div className="field">
          <label htmlFor="directory-query" className="visually-hidden">
            {label}
          </label>
          <input
            id="directory-query"
            name="q"
            type="search"
            maxLength={120}
            defaultValue={query}
            placeholder={placeholder}
          />
        </div>
        <button type="submit">Search</button>
      </div>
      {query ? (
        <Link href={clearHref} className="small directory-clear">
          Clear search
        </Link>
      ) : null}
    </form>
  );
}
