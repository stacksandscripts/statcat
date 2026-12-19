'use client';

import { useRouter } from 'next/navigation';
import { useTransition, type FormEvent } from 'react';

export function DayPicker({ defaultDate }: { defaultDate?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function openDay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const date = new FormData(event.currentTarget).get('date');
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    startTransition(() => router.push(`/days/${date}`));
  }

  return (
    <form
      method="get"
      className="day-picker"
      aria-label="Find a day"
      aria-busy={pending}
      onSubmit={openDay}
    >
      <label className="field">
        <span>Go to date</span>
        <input
          type="date"
          name="date"
          defaultValue={defaultDate}
          max="9999-12-31"
          required
          disabled={pending}
        />
      </label>
      <button type="submit" className="secondary" disabled={pending}>
        {pending ? 'Opening…' : 'Open day'}
      </button>
    </form>
  );
}
