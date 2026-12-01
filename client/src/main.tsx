import React from "react";
import ReactDOM from "react-dom/client";
import { basePath, ErrorBoundary, OnScreenKeyboard } from "@bargames/gamekit/client";
import { GuestPage } from "./pages/GuestPage";
import { TvPage } from "./pages/TvPage";
import { HostPage } from "./pages/HostPage";
import "./index.css";

// bargames.json routes: player "/" (phones), table "/tv", host "/host", admin "/admin".
// Under path routing the page is at /captions/tv: drop the prefix first.
const prefix = basePath();
const here = prefix && location.pathname.startsWith(prefix) ? location.pathname.slice(prefix.length) : location.pathname;
const path = here.replace(/\/+$/, "") || "/";
const page =
  path === "/tv" ? <TvPage /> : path === "/host" ? <HostPage admin={false} /> : path.startsWith("/admin") ? <HostPage admin /> : <GuestPage />;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary
      fallback={(_error, reload) => (
        <div className="center-page">
          <h1>Something broke</h1>
          <p className="muted">Reloading usually fixes it.</p>
          <button className="primary" onClick={reload}>
            Reload
          </button>
        </div>
      )}
    >
      {page}
    </ErrorBoundary>
    {/* Kit 0.10: big keys on the box's touch screens; hidden elsewhere. */}
    <OnScreenKeyboard />
  </React.StrictMode>,
);
