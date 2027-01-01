"use client";

// One dialog for the whole dashboard, opened with a promise instead of the browser's confirm()/prompt():
//   if (await askConfirm({ title: "Cancel order #12?", confirmLabel: "Cancel order", danger: true })) …
// The browser's pop-ups are small, look like an error from the site, and can't say which button is risky.

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useEffect, useRef, useState } from "react";
import { Button } from "./primitives";
import { tNow } from "../i18n";

type ConfirmOptions = {
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button, for things that can't be undone. */
  danger?: boolean;
};
type LinkOptions = { title: string; body?: string; link: string };

type Request =
  | ({ kind: "confirm" } & ConfirmOptions & { resolve: (ok: boolean) => void })
  | ({ kind: "link" } & LinkOptions & { resolve: (ok: boolean) => void });

let show: ((request: Request) => void) | null = null;

/** Asks a yes/no question. Resolves true for the confirm button, false for cancel, Escape or a tap outside. */
export function askConfirm(options: ConfirmOptions): Promise<boolean> {
  if (!show) return Promise.resolve(window.confirm([options.title, options.body].filter(Boolean).join("\n\n")));
  return new Promise((resolve) => show!({ kind: "confirm", ...options, resolve }));
}

/** Shows a link to copy by hand (when copying to the clipboard is blocked). */
export function showLink(options: LinkOptions): Promise<boolean> {
  if (!show) {
    window.prompt(options.title, options.link);
    return Promise.resolve(true);
  }
  return new Promise((resolve) => show!({ kind: "link", ...options, resolve }));
}

/** Put once in the PageBot layout. */
export function DialogHost() {
  // The last question stays set after it is answered, so its text is still there while the box slides away
  const [request, setRequest] = useState<Request | null>(null);
  const [open, setOpen] = useState(false);
  const linkInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    show = (next) => {
      setRequest((current) => {
        current?.resolve(false); // a second question replaces the first, which counts as "no" (no-op if answered)
        return next;
      });
      setOpen(true);
    };
    return () => {
      show = null;
    };
  }, []);

  const close = (ok: boolean) => {
    request?.resolve(ok);
    setOpen(false);
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(open) => (open ? undefined : close(false))}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="pb-overlay fixed inset-0 z-[60] bg-black/50" />
        <DialogPrimitive.Content
          role="alertdialog"
          className="pb-dialog fixed inset-x-0 bottom-0 z-[60] max-h-[85dvh] overflow-y-auto rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl focus:outline-none sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl"
          onOpenAutoFocus={(e) => {
            if (request?.kind === "link") {
              e.preventDefault();
              linkInput.current?.select();
            }
          }}
        >
          {request ? (
            <>
              <DialogPrimitive.Title className="text-lg font-semibold text-gray-900">{request.title}</DialogPrimitive.Title>
              {request.body ? (
                <DialogPrimitive.Description className="mt-2 text-base text-gray-600">{request.body}</DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">{request.title}</DialogPrimitive.Description>
              )}
              {request.kind === "link" ? (
                <input
                  ref={linkInput}
                  readOnly
                  value={request.link}
                  aria-label={tNow("Link")}
                  onFocus={(e) => e.target.select()}
                  className="mt-4 w-full rounded-lg border border-gray-300 bg-gray-50 px-3 py-3 text-base"
                />
              ) : null}
              <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                {request.kind === "confirm" ? (
                  <>
                    {/* Focus starts on the safe choice: pressing Enter by habit never confirms */}
                    <Button variant="secondary" onClick={() => close(false)} autoFocus>
                      {request.cancelLabel || tNow("Cancel")}
                    </Button>
                    <Button variant={request.danger ? "danger" : "primary"} onClick={() => close(true)}>
                      {request.confirmLabel || tNow("OK")}
                    </Button>
                  </>
                ) : (
                  <Button onClick={() => close(true)}>{tNow("Done")}</Button>
                )}
              </div>
            </>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
