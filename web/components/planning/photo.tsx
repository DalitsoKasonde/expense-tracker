"use client";

import { useRef } from "react";
import { VisionIcon } from "@/components/nav-icons";
import { usePhoto, usePhotoChange } from "@/lib/use-photo";

/** A goal's photo. Until there is one, the sky from Today stands in for it. */
export function GoalPhoto({ id }: { id: string | null }) {
  const url = usePhoto(id);
  return (
    <div className="goalPhoto" aria-hidden="true" style={url ? { backgroundImage: `url("${url}")` } : undefined}>
      {id ? null : <VisionIcon />}
    </div>
  );
}

/** Opens the device's own chooser, which on a phone offers the camera too. */
export function ChoosePhoto({ children, className, disabled, onChoose }: { children: React.ReactNode; className: string; disabled?: boolean; onChoose: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={className} disabled={disabled} onClick={() => input.current?.click()}>{children}</button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        data-testid="photo-file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Emptied, so that choosing the same picture again is still a change.
          event.target.value = "";
          if (file) onChoose(file);
        }}
      />
    </>
  );
}

/** Adds, changes or removes the photo kept at `path`. */
export function PhotoButtons({ path, photoId }: { path: string; photoId: string | null }) {
  const { choose, remove, busy, error } = usePhotoChange(path, photoId);
  return (
    <div className="grid gap-1">
      <div className="flex flex-wrap gap-x-4">
        <ChoosePhoto className="planLink photoLink" disabled={busy} onChoose={(file) => void choose(file)}>{busy ? "Saving photo..." : photoId ? "Change photo" : "Add a photo"}</ChoosePhoto>
        {photoId && !busy ? <button type="button" className="planLink photoLink is-quiet" onClick={() => void remove()}>Remove photo</button> : null}
      </div>
      {error ? <p role="alert" className="text-sm font-semibold text-negative">{error}</p> : null}
    </div>
  );
}
