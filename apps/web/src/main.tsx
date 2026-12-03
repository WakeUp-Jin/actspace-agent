import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { HostsStore } from "./connection/hosts-store";
import "./styles/index.css";

const store = new HostsStore();
createRoot(document.getElementById("root")!).render(<StrictMode><App store={store} /></StrictMode>);
