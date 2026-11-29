import { Navigate } from "react-router";

/** Calibration is merged into Taste; keep the old route working for existing bookmarks. */
export function Calibration() {
  return <Navigate to="/taste#calibration" replace />;
}
