import { useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api } from "../../../../convex/_generated/api";
import { errorText } from "../lib/errors";

/** Opens a project share link (5.2.3) for the signed-in user, then goes to the project. */
export function Join() {
  const { token = "" } = useParams();
  const redeem = useMutation(api.sharing.redeemLink);
  const navigate = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    redeem({ token })
      .then((pid) => navigate(`/app/p/${pid}`, { replace: true }))
      .catch((e) => setErr(errorText(e).message));
  }, [token, redeem, navigate]);
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f6f8fa] p-6">
      <div className="max-w-md border border-line bg-white p-6 text-[14px]">
        {err ? (
          <>
            <h1 className="text-[20px] font-bold">This link does not work</h1>
            <p className="mt-2 text-steel">{err}</p>
            <Link to="/app" className="mt-4 inline-block text-active hover:underline">
              Go to your projects
            </Link>
          </>
        ) : (
          <p className="label-tech text-steel">Opening the shared project…</p>
        )}
      </div>
    </div>
  );
}
