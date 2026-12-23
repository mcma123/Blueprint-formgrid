import { useAction } from "convex/react";
import { useEffect, useState } from "react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { errorText } from "../../lib/errors";

/** A short-lived signed URL for one artifact, fetched when the artifact changes. */
export function useSignedUrl(artifactId: Id<"artifacts"> | undefined): {
  url: string | null;
  error: string | null;
} {
  const getUrl = useAction(api.artifacts.downloadUrl);
  const [state, setState] = useState<{ url: string | null; error: string | null }>({
    url: null,
    error: null,
  });
  useEffect(() => {
    if (!artifactId) {
      setState({ url: null, error: null });
      return;
    }
    let live = true;
    getUrl({ artifactId }).then(
      (r) => live && setState({ url: r.url, error: null }),
      (e: unknown) => live && setState({ url: null, error: errorText(e).message }),
    );
    return () => {
      live = false;
    };
  }, [artifactId, getUrl]);
  return state;
}

export function useDownloader() {
  const getUrl = useAction(api.artifacts.downloadUrl);
  return async (artifactId: Id<"artifacts">) => {
    const { url, fileName } = await getUrl({ artifactId });
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
}
