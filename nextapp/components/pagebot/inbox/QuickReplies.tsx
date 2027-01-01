"use client";

// Saved replies: the owner's common answers ("Your parcel ships tomorrow", "bKash number: …"), one tap to put
// in the reply box. Edited right here, saved on the shop so every device has them.

import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import apiClient from "../../../app/lib/api-client";
import { errorMessage, inputClass } from "../types";
import { Button } from "../ui/primitives";
import { toast } from "../ui/toast";
import { askConfirm } from "../ui/dialogs";
import { useT } from "../i18n";

/** Keep in step with the server's MAX_QUICK_REPLIES. */
const MAX_REPLIES = 30;

export default function QuickReplies({ shopId, current, onPick }: { shopId: string; current: string; onPick: (text: string) => void }) {
  const t = useT();
  const [replies, setReplies] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [newReply, setNewReply] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    apiClient
      .get(`/api/pagebot/shops/${shopId}`)
      .then((res) => setReplies(res.data?.quickReplies || []))
      .catch(() => undefined); // the chips just don't show
  }, [shopId]);

  const save = async (next: string[]) => {
    setSaving(true);
    setError("");
    try {
      const res = await apiClient.patch(`/api/pagebot/shops/${shopId}`, { quickReplies: next, previous: { quickReplies: replies } });
      setReplies(res.data.quickReplies || []);
      return true;
    } catch (e: any) {
      // Changed on another device meanwhile: show the newest list
      if (e?.response?.status === 409 && e.response.data?.shop) setReplies(e.response.data.shop.quickReplies || []);
      setError(errorMessage(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const add = async () => {
    const text = newReply.trim();
    if (!text) return;
    if (replies.includes(text)) {
      setError(t("That reply is already saved."));
      return;
    }
    if (await save([...replies, text])) {
      setNewReply("");
      toast(t("Reply saved"));
    }
  };

  const startEditing = () => {
    setEditing(true);
    // The reply being typed is the likely one to keep
    setNewReply(current.trim());
    setError("");
  };

  if (editing) {
    return (
      <div className="pb-appear max-h-64 space-y-2 overflow-y-auto border-t border-gray-200 bg-gray-50 p-3">
        <div className="flex items-center justify-between">
          <span className="text-sm font-semibold">{t("Saved replies")}</span>
          <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
            {t("Done")}
          </Button>
        </div>
        {error ? <div className="text-sm text-red-700">{error}</div> : null}
        <ul className="space-y-1">
          {replies.map((r) => (
            <li key={r} className="flex items-start gap-2 rounded-lg bg-white p-2 text-sm">
              <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{r}</span>
              <button
                type="button"
                aria-label={t("Delete saved reply: {text}", { text: r.slice(0, 40) })}
                disabled={saving}
                onClick={async () => {
                  if (await askConfirm({ title: t("Delete this saved reply?"), body: r.length > 120 ? `${r.slice(0, 120)}…` : r, confirmLabel: t("Delete"), danger: true }))
                    await save(replies.filter((x) => x !== r));
                }}
                className="flex h-8 w-8 flex-none items-center justify-center rounded-full text-gray-500 hover:bg-gray-100 hover:text-red-700"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
        {replies.length < MAX_REPLIES ? (
          <div className="flex gap-2">
            <textarea
              className={`${inputClass} min-h-11 resize-y`}
              rows={1}
              maxLength={1000}
              placeholder={t("A reply you send often")}
              aria-label={t("New saved reply")}
              value={newReply}
              onChange={(e) => setNewReply(e.target.value)}
            />
            <Button onClick={add} disabled={saving || !newReply.trim()}>
              {t("Save")}
            </Button>
          </div>
        ) : (
          <p className="text-sm text-gray-600">{t("That's the most ({max}). Delete one to add another.", { max: MAX_REPLIES })}</p>
        )}
      </div>
    );
  }

  return (
    <div className="flex gap-2 overflow-x-auto border-t border-gray-200 px-2 pt-2 md:px-3" aria-label={t("Saved replies")}>
      {replies.map((r) => (
        <button
          key={r}
          type="button"
          title={r}
          onClick={() => onPick(r)}
          className="min-h-9 max-w-[14rem] flex-none truncate rounded-full border border-gray-300 bg-white px-3 text-sm text-gray-700 hover:bg-gray-50"
        >
          {r}
        </button>
      ))}
      <button
        type="button"
        onClick={startEditing}
        className="flex min-h-9 flex-none items-center gap-1 rounded-full border border-dashed border-gray-300 px-3 text-sm text-gray-600 hover:bg-gray-50"
      >
        <Plus className="h-4 w-4" aria-hidden />
        {replies.length ? t("Edit") : t("Save a reply")}
      </button>
    </div>
  );
}
