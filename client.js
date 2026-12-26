window.__ModuleLoader__.load({
  id: '@local/dsh-kde-notification-links',
  factory() {
    const OPEN = 'dsh-kde-open-session';
    const STATUS = 'dsh-kde-navigation-status';
    const QUERY = 'dsh-kde-session';
    const ACTIVATION = 'dsh-kde-activation';
    const EXPIRES = 'dsh-kde-expires';
    const ACK_PATH = '/dsh-kde-notification-links/ack';
    const DEADLINE_MS = 20000;
    const validNonce = value => typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/u.test(value);
    const boundedToken = (value, max) => typeof value === 'string' && value.length > 0
      && value.length <= max && !/[\u0000-\u0020\u007f]/u.test(value);
    const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const allowedKeys = (data, keys) => Object.keys(data).every(key => keys.includes(key));

    return {
      name: 'dsh-kde-notification-links',
      inject: ['uiWorkspace', 'sessions', 'workspaces', 'layout'],
      apply(ctx) {
        ctx.effect(() => {
          const origin = window.location.origin;
          let active = true;
          let pending;
          let pumping = false;
          let dirty = false;
          let refreshInFlight = false;
          const completed = new Map();
          const reports = new Set();
          const warn = error => {
            try { ctx.logger?.warn('KDE notification activation acknowledgment failed: '
              + String(error?.message ?? error).slice(0, 500)); } catch { /* Logging cannot break navigation. */ }
          };

          const status = () => {
            const rows = Object.values(ctx.sessions.list.getSnapshot().byId);
            const selected = rows.find(row => (row.retainedBy?.mainView ?? 0) > 0)?.id ?? null;
            return { currentSessionId: selected, selectedSessionId: selected,
              activePanelId: ctx.layout.panelInfo.getSnapshot().activePanelId };
          };
          const post = message => { if (active) window.postMessage(message, origin); };
          const result = (request, ok, error) => ({
            type: OPEN + '-result', requestId: request.requestId, ok,
            sessionId: request.sessionId, ...status(), ...(error ? { error } : {}),
          });
          const reportActivation = (request, reply) => {
            if (!request.fromQuery || request.sessionId !== request.queryValue || !validNonce(request.queryActivationToken)) return;
            const url = new URL(ACK_PATH, origin);
            url.searchParams.set('token', request.queryActivationToken);
            url.searchParams.set('state', JSON.stringify({ ok: reply.ok, sessionId: reply.sessionId,
              selectedSessionId: reply.selectedSessionId, activePanelId: reply.activePanelId,
              ...(reply.error ? { error: reply.error } : {}) }));
            const controller = new window.AbortController();
            reports.add(controller);
            try {
              Promise.resolve(window.fetch(url.href, { method: 'GET', credentials: 'same-origin',
                cache: 'no-store', signal: controller.signal })).then(
                response => { if (active && !response.ok) warn('HTTP ' + response.status); },
                error => { if (active && !controller.signal.aborted) warn(error); },
              ).finally(() => { reports.delete(controller); });
            } catch (error) { reports.delete(controller); if (active) warn(error); }
          };
          const consumeQuery = (request, ok) => {
            if (request.queryValue === null) return;
            const url = new URL(window.location.href);
            if (url.searchParams.get(QUERY) !== request.queryValue) return;
            // A failed generated activation must not turn into a legacy URL on reload.
            if (ok || request.queryActivationToken !== null || request.expiresValue !== null) url.searchParams.delete(QUERY);
            if (request.queryActivationToken !== null && url.searchParams.get(ACTIVATION) === request.queryActivationToken) {
              url.searchParams.delete(ACTIVATION);
            }
            if (request.expiresValue !== null && url.searchParams.get(EXPIRES) === request.expiresValue) url.searchParams.delete(EXPIRES);
            try { window.history.replaceState(window.history.state, '', url.href); } catch (error) { warn(error); }
          };
          const isActivation = request => request.activationToken !== null;
          const activationError = request => {
            if (request.deadlineAt !== undefined && Date.now() >= request.deadlineAt) return 'Notification navigation deadline has expired.';
            if (!isActivation(request)) return;
            if (!validNonce(request.activationToken)) return 'Invalid notification activation token.';
            if (!Number.isSafeInteger(request.expiresAt) || (request.fromQuery
              && (typeof request.expiresValue !== 'string' || !/^[0-9]{10,16}$/u.test(request.expiresValue)))) return 'Invalid notification activation deadline.';
            const remaining = request.expiresAt - Date.now();
            if (remaining <= 0) return 'Notification activation has expired.';
            if (remaining > 60000) return 'Notification activation deadline is too far in the future.';
          };
          const finish = (request, ok, error) => {
            if (pending !== request) return;
            window.clearTimeout(request.timer);
            pending = undefined;
            request.probeController?.abort();
            const reply = result(request, ok, error);
            reportActivation(request, reply);
            consumeQuery(request, ok);
            for (const requestId of request.aliases) {
              const aliased = { ...reply, requestId };
              completed.set(requestId, aliased);
              if (completed.size > 64) completed.delete(completed.keys().next().value);
              post(aliased);
            }
          };
          const armDeadline = request => {
            window.clearTimeout(request.timer);
            request.timer = window.setTimeout(() => {
              if (!active || pending !== request) return;
              finish(request, false, activationError(request) ?? (request.refreshing ? 'Session catalog refresh did not complete in time.'
                : request.stage === 'waiting' ? 'DSH catalogs did not become ready in time.'
                  : 'Session selection did not complete in time.'));
            }, Math.max(0, Math.min(request.deadlineAt - Date.now(), isActivation(request) ? request.expiresAt - Date.now() : Infinity)));
          };
          const openRequest = request => {
            if (!active || pending !== request) return false;
            const expired = activationError(request);
            if (expired) { finish(request, false, expired); return false; }
            const sessions = ctx.sessions.list.getSnapshot(); const workspaces = ctx.workspaces.list.getSnapshot();
            if (sessions.phase !== 'ready' || workspaces.phase !== 'ready' || !Object.hasOwn(sessions.byId, request.sessionId)
              || workspaces.archivedSessionIds.includes(request.sessionId)) return false;
            if (request.stage !== 'waiting') return true;
            request.stage = 'confirming';
            try { ctx.uiWorkspace.openSession(request.sessionId); }
            catch (error) { finish(request, false, String(error?.message ?? error).slice(0, 500)); return false; }
            return true;
          };
          const validateHostActivation = async request => {
            request.probing = true;
            const controller = new window.AbortController();
            request.probeController = controller; reports.add(controller);
            const url = new URL(ACK_PATH, origin); url.searchParams.set('token', request.activationToken);
            try {
              const response = await window.fetch(url.href, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
              if (response.status !== 200) throw new Error('Host activation token is not active (HTTP ' + response.status + ').');
              const value = await response.json();
              if (!active || pending !== request || controller.signal.aborted) return;
              const expired = activationError(request);
              if (expired) { finish(request, false, expired); return; }
              if (value?.ok !== true || value.sessionId !== request.sessionId || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= Date.now()) {
                throw new Error('Host activation token does not match this Session or deadline.');
              }
              request.expiresAt = Math.min(request.expiresAt, value.expiresAt); armDeadline(request);
              request.probing = false; request.probeController = undefined; reports.delete(controller);
              // No cached probe: check current catalog/deadline and open in this same continuation.
              openRequest(request); pump();
            } catch (error) {
              if (active && pending === request && !controller.signal.aborted) finish(request, false, activationError(request)
                ?? ('Could not validate notification activation: ' + String(error?.message ?? error).slice(0, 400)));
            } finally { reports.delete(controller); }
          };

          const pump = () => {
            if (!active) return;
            if (pumping) { dirty = true; return; }
            pumping = true;
            try {
              do {
                dirty = false;
                const request = pending;
                if (!request) break;
                const expired = activationError(request);
                if (expired) { finish(request, false, expired); continue; }
                if (request.refreshing || request.probing) break;
                const sessions = ctx.sessions.list.getSnapshot();
                const workspaces = ctx.workspaces.list.getSnapshot();
                if (sessions.phase !== 'ready' || workspaces.phase !== 'ready') break;
                if (!Object.hasOwn(sessions.byId, request.sessionId)) {
                  if (!request.refreshAttempted && typeof ctx.sessions.refresh === 'function') {
                    request.refreshAttempted = true;
                    request.refreshing = true;
                    if (!refreshInFlight) {
                      refreshInFlight = true;
                      const settleRefresh = (ok, error) => {
                        refreshInFlight = false;
                        if (!active || !pending?.refreshing) return;
                        const latest = pending;
                        latest.refreshing = false;
                        const expired = activationError(latest);
                        if (expired) finish(latest, false, expired);
                        else if (ok) pump();
                        else finish(latest, false, 'Could not refresh the Session catalog: '
                          + String(error?.message ?? error ?? 'Unknown error').slice(0, 400));
                      };
                      try {
                        Promise.resolve(ctx.sessions.refresh()).then(
                          () => settleRefresh(true), error => settleRefresh(false, error),
                        );
                      } catch (error) { settleRefresh(false, error); }
                    }
                    // Reentrant list changes or a newer request may need one more pass.
                    continue;
                  }
                  finish(request, false, 'Session not found in the current Host catalog.');
                  continue;
                }
                if (workspaces.archivedSessionIds.includes(request.sessionId)) {
                  finish(request, false, 'Archived sessions cannot be opened.');
                  continue;
                }
                if (request.stage === 'waiting') {
                  const expired = activationError(request);
                  if (expired) { finish(request, false, expired); continue; }
                  if (isActivation(request)) { void validateHostActivation(request); continue; }
                  openRequest(request);
                }
                if (pending !== request) { dirty = true; continue; }
                const current = status();
                if (current.currentSessionId === request.sessionId && current.activePanelId === null) {
                  finish(request, true);
                }
              } while (dirty);
            } finally { pumping = false; }
          };
          const enqueue = (requestId, sessionId, options = {}) => {
            const activationToken = options.fromQuery ? new URL(window.location.href).searchParams.get(ACTIVATION) : options.navigationToken ?? null;
            const previous = completed.get(requestId);
            if (previous) {
              const current = status();
              const stillSelected = previous.ok && previous.sessionId === sessionId
                && current.currentSessionId === sessionId && current.activePanelId === null;
              post({ ...previous, ...current, ok: Boolean(stillSelected),
                ...(!stillSelected ? { error: 'Request was already handled; use a new requestId.' } : {}) });
              return;
            }
            if (pending?.sessionId === sessionId && pending.activationToken === activationToken) {
              if (pending.aliases.size >= 64 && !pending.aliases.has(requestId)) {
                post(result({ requestId, sessionId }, false, 'Too many duplicate navigation requests.')); return;
              }
              pending.aliases.add(requestId);
              if (activationToken !== null && Number.isSafeInteger(options.expiresAt)) {
                pending.expiresAt = Math.min(pending.expiresAt, options.expiresAt); armDeadline(pending);
              }
              pump(); return;
            }
            if (pending) finish(pending, false, 'Superseded by a newer notification request.');
            const url = new URL(window.location.href);
            const request = { requestId, sessionId, stage: 'waiting',
              refreshAttempted: false, refreshing: false,
              aliases: new Set([requestId]), fromQuery: options.fromQuery === true, queryValue: url.searchParams.get(QUERY),
              queryActivationToken: url.searchParams.get(ACTIVATION), activationToken, expiresValue: url.searchParams.get(EXPIRES),
              expiresAt: options.fromQuery ? Number(url.searchParams.get(EXPIRES)) : options.expiresAt, deadlineAt: Date.now() + DEADLINE_MS, timer: undefined };
            pending = request;
            const expired = activationError(request);
            if (expired) { finish(request, false, expired); return; }
            armDeadline(request);
            pump();
          };
          const onMessage = event => {
            if (!active || event.source !== window || event.origin !== origin || !record(event.data)) return;
            const data = event.data;
            if (!boundedToken(data.requestId, 128)) return;
            if (data.type === STATUS && allowedKeys(data, ['type', 'requestId'])) {
              post({ type: STATUS + '-result', requestId: data.requestId, ok: true, ...status() });
              return;
            }
            if (data.type !== OPEN) return;
            const hasActivation = Object.hasOwn(data, 'navigationToken') || Object.hasOwn(data, 'expiresAt');
            if (!boundedToken(data.sessionId, 256) || !allowedKeys(data, ['type', 'requestId', 'sessionId', 'navigationToken', 'expiresAt'])
              || (hasActivation && (!validNonce(data.navigationToken) || !Number.isSafeInteger(data.expiresAt)))) {
              post(result({ requestId: data.requestId,
                sessionId: boundedToken(data.sessionId, 256) ? data.sessionId : null }, false, 'Invalid navigation request.'));
              return;
            }
            enqueue(data.requestId, data.sessionId, hasActivation ? { navigationToken: data.navigationToken, expiresAt: data.expiresAt } : {});
          };

          window.addEventListener('message', onMessage);
          const stopSessions = ctx.sessions.list.subscribe(pump);
          const stopWorkspaces = ctx.workspaces.list.subscribe(pump);
          const stopPanels = ctx.layout.panelInfo.subscribe(pump);
          const target = new URL(window.location.href).searchParams.get(QUERY);
          if (target !== null) {
            if (boundedToken(target, 256)) enqueue('dsh-kde-startup-query', target, { fromQuery: true });
            else {
              const request = { requestId: 'dsh-kde-startup-query', sessionId: null, queryValue: target,
                queryActivationToken: new URL(window.location.href).searchParams.get(ACTIVATION),
                expiresValue: new URL(window.location.href).searchParams.get(EXPIRES) };
              consumeQuery(request, false);
              post(result(request, false, 'Invalid session in notification URL.'));
            }
          }
          return () => {
            if (!active) return;
            active = false;
            if (pending) window.clearTimeout(pending.timer);
            pending = undefined;
            completed.clear();
            for (const controller of reports) controller.abort();
            reports.clear();
            window.removeEventListener('message', onMessage);
            stopSessions(); stopWorkspaces(); stopPanels();
          };
        }, 'dsh-kde: notification session navigation');
      },
    };
  },
});
