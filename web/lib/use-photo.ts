"use client";

import { useSession } from "next-auth/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApiCall } from "./client-api";
import { deviceUser } from "./device-user";
import { deleteCachedData, getCachedData, getCachedPaths } from "./offline-db";
import { PhotoError, shrinkPhoto } from "./shrink-photo";
import { usePlanChange } from "./use-planning";

const photoPath = (id: string) => `/v1/photos/${id}`;

/**
 * A person's photo, ready to show, or null while there is none to show.
 *
 * The copy on the device is used first and never checked: a photo's id changes
 * with the picture. It is cleared at sign-out with everything else kept there.
 */
export function usePhoto(id: string | null | undefined): string | null {
  const { status } = useSession();
  const apiCall = useApiCall();
  const [shown, setShown] = useState<{ id: string; url: string } | null>(null);

  useEffect(() => {
    if (!id || status === "loading") return;
    let gone = false;
    void (async () => {
      const owner = deviceUser();
      const kept = owner ? await getCachedData<{ data: string }>(owner, photoPath(id)) : null;
      const photo = kept?.data ?? await apiCall<{ data: string }>(photoPath(id));
      if (!gone && photo?.data) setShown({ id, url: `data:image/jpeg;base64,${photo.data}` });
    })().catch(() => {
      // Everything a photo decorates reads without it.
    });
    return () => { gone = true; };
  }, [apiCall, id, status]);

  return id && shown?.id === id ? shown.url : null;
}

/**
 * Drops the copies of photos that are on no goal and not on Today: replaced or
 * removed on another device, or deleted with their goal.
 */
export async function forgetOtherPhotos(goalPhotoIds: Array<string | null>) {
  const owner = deviceUser();
  // Without a connection the list may be older than the photos.
  if (!owner || !navigator.onLine) return;
  const today = await getCachedData<{ photoId?: string | null }>(owner, "/v1/today");
  const shown = new Set([...goalPhotoIds, today?.data.photoId].map((id) => photoPath(id ?? "")));
  for (const path of await getCachedPaths(owner)) {
    if (path.startsWith(photoPath("")) && !shown.has(path)) await deleteCachedData(owner, path);
  }
}

/** Puts a photo at `path`, or takes away the one there. */
export function usePhotoChange(path: string, photoId: string | null | undefined) {
  const { change, error, saving, clearError } = usePlanChange();
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState("");
  const old = useRef(photoId);
  old.current = photoId;

  const forget = useCallback(() => {
    const owner = deviceUser();
    if (owner && old.current) void deleteCachedData(owner, photoPath(old.current));
  }, []);

  const choose = useCallback(async (file: Blob, to = path): Promise<boolean> => {
    clearError();
    setProblem("");
    setPreparing(true);
    try {
      const data = await shrinkPhoto(file);
      const { saved } = await change(to, { method: "POST", body: { data } });
      if (saved) forget();
      return saved;
    } catch (caught) {
      setProblem(caught instanceof PhotoError ? caught.message : "That picture couldn't be used. Try another one.");
      return false;
    } finally {
      setPreparing(false);
    }
  }, [change, clearError, forget, path]);

  const remove = useCallback(async (): Promise<boolean> => {
    setProblem("");
    const { saved } = await change(path, { method: "DELETE" });
    if (saved) forget();
    return saved;
  }, [change, forget, path]);

  return { choose, remove, busy: preparing || saving, error: problem || error };
}
