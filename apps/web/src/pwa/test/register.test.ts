import { registerServiceWorker } from "../register";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([true, false])("does not reload on first control, and reloads once on update (controlled=%s)", controlled => {
  const reload = vi.fn();
  const serviceWorker = Object.assign(new EventTarget(), {
    controller: controlled ? {} : null,
    register: vi.fn(() => new Promise(() => {})),
  });
  vi.stubEnv("PROD", true);
  vi.stubGlobal("window", { isSecureContext: true, location: { reload } });
  vi.stubGlobal("navigator", { serviceWorker });
  registerServiceWorker(vi.fn());
  expect(serviceWorker.register).toHaveBeenCalledOnce();
  if (!controlled) {
    serviceWorker.controller = {};
    serviceWorker.dispatchEvent(new Event("controllerchange"));
    expect(reload).not.toHaveBeenCalled();
  }
  serviceWorker.dispatchEvent(new Event("controllerchange"));
  serviceWorker.dispatchEvent(new Event("controllerchange"));
  expect(reload).toHaveBeenCalledOnce();
});
