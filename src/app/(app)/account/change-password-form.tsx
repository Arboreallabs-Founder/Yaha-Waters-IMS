"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { changeMyPassword } from "./actions";

/** Change your own password: the new one, typed twice. */
export function ChangePasswordForm() {
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setPending(true);
    setError(null);
    setDone(false);
    const res = await changeMyPassword(new FormData(form));
    setPending(false);
    if (res?.error) { setError(res.error); return; }
    form.reset();
    setDone(true);
  }

  return (
    <form onSubmit={onSubmit} className="max-w-sm space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="new-password">New password</Label>
        <Input id="new-password" name="password" type="password" autoComplete="new-password" minLength={6} required />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="confirm-password">Type it again</Label>
        <Input id="confirm-password" name="confirm" type="password" autoComplete="new-password" minLength={6} required />
      </div>
      <p className="text-xs text-muted-foreground">At least 6 characters. Use the new password the next time you sign in.</p>
      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {done && <p className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-700">Password changed.</p>}
      <Button type="submit" loading={pending}>Change password</Button>
    </form>
  );
}
