"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Undo2, X } from "lucide-react";
import { startNavProgress } from "@/components/navigation-progress";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog } from "@/components/ui/dialog";
import { rejectPo } from "../actions";

/**
 * Reject a PO that hasn't been sent yet.
 *   reject  — an approver rejects a revision: the version it replaced comes back.
 *   discard — the revision's creator throws it away (reason optional).
 *   sendBack — an approver rejects a brand-new PO: it goes back to draft.
 */
export function RejectPoButton({
  poId,
  poNo,
  mode,
  previousPoNo,
  basePath = "/purchase-orders",
  size,
}: {
  poId: string;
  poNo: string;
  mode: "reject" | "discard" | "sendBack";
  previousPoNo?: string | null;
  basePath?: string;
  size?: "sm" | "default";
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const reasonRequired = mode !== "discard";
  const previous = previousPoNo ?? "the previous version";

  const copy = {
    reject: {
      button: "Reject",
      title: `Reject ${poNo}`,
      description: `${previous} comes back exactly as it was, with anything already received against it. ${poNo} is kept as a cancelled record with your reason.`,
      confirm: `Reject and restore ${previous}`,
    },
    discard: {
      button: "Discard revision",
      title: `Discard ${poNo}`,
      description: `${previous} comes back exactly as it was, with anything already received against it. ${poNo} is kept as a cancelled record.`,
      confirm: `Discard and restore ${previous}`,
    },
    sendBack: {
      button: "Reject",
      title: `Send ${poNo} back to draft`,
      description: "Its signatures are cleared, and the person who raised it is told why so they can fix it and Sign & Send again.",
      confirm: "Send back to draft",
    },
  }[mode];

  function close() {
    setOpen(false);
    setReason("");
    setError(null);
  }

  async function onConfirm() {
    setPending(true);
    setError(null);
    const fd = new FormData();
    fd.set("po_id", poId);
    fd.set("reason", reason);
    const res = await rejectPo(fd);
    setPending(false);
    if (res?.error) {
      setError(res.error);
      return;
    }
    close();
    if (res.restoredId) {
      startNavProgress();
      router.push(`${basePath}/${res.restoredId}`);
    } else {
      router.refresh();
    }
  }

  return (
    <>
      <Button variant="outline" size={size} onClick={() => setOpen(true)}>
        {mode === "sendBack" ? <Undo2 className="size-4" /> : <X className="size-4" />} {copy.button}
      </Button>
      <Dialog open={open} onClose={close} title={copy.title} description={copy.description}>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={`reject-reason-${poId}`}>Reason{reasonRequired ? "" : " (optional)"}</Label>
            <Textarea
              id={`reject-reason-${poId}`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={mode === "discard" ? "Why it isn't needed" : "What needs to change"}
            />
          </div>
          {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={close}>Cancel</Button>
            <Button
              type="button"
              variant="destructive"
              loading={pending}
              disabled={reasonRequired && !reason.trim()}
              onClick={onConfirm}
            >
              {copy.confirm}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
