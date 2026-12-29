/**
 * Browser half of Delete session.
 *
 * Registers one structured session-menu contribution (after Archive), its
 * trash glyph, and a frame-wide confirmation dialog. The Host route performs
 * the deletion; this module only collects confirmation and renders feedback.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-session-delete',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'sessionDelete'
    const ICON_KEY = 'session-delete.trash'
    const API_PATH = '/api/dsh-session-delete/delete'

    const STRINGS = {
      en: {
        'menu.delete': 'Delete session',
        'dialog.title': 'Delete this session?',
        'dialog.desc': 'The conversation history, attached images, and derived caches will be permanently removed. This cannot be undone.',
        'dialog.cancel': 'Cancel',
        'dialog.confirm': 'Delete permanently',
        'dialog.deleting': 'Deleting…',
        'notify.deleted': 'Deleted session “{title}”',
        'untitled': 'Untitled session',
        'error.INVALID_ID': 'This session ID is not valid.',
        'error.BUSY': 'Another session deletion is already in progress. Please wait a moment.',
        'error.SESSION_LIVE': 'This session is active or still open in DSH. Switch to another session and try again; if DSH still reports it as open, restart DSH first.',
        'error.SUBAGENT_LIVE': 'A subagent belonging to this session is still active. Wait for it to finish, then try again.',
        'error.UNSUPPORTED_LAYOUT': 'This session uses a storage layout that the plugin cannot delete safely.',
        'error.FILE_DELETE_FAILED': 'Some session files could not be removed. Close anything that may be using them, then try again.',
        'error.REGISTRY_CLEANUP_FAILED': 'The session files were removed, but DSH could not update its session index. Restart DSH, then try deleting the same row again.',
        'error.DELETE_FAILED': 'The session could not be deleted. Please try again.',
        'error.NETWORK': 'Could not reach the DSH host. Check that DSH is still running, then try again.',
        'error.UNKNOWN': 'The session could not be deleted.',
      },
      zh: {
        'menu.delete': '删除会话',
        'dialog.title': '删除这个会话？',
        'dialog.desc': '将永久删除该会话的聊天记录、引用图片和派生缓存，且无法恢复。',
        'dialog.cancel': '取消',
        'dialog.confirm': '永久删除',
        'dialog.deleting': '正在删除…',
        'notify.deleted': '已删除会话「{title}」',
        'untitled': '未命名会话',
        'error.INVALID_ID': '会话 ID 无效。',
        'error.BUSY': '另一个会话正在删除中，请稍候再试。',
        'error.SESSION_LIVE': '该会话正在运行或仍被 DSH 打开，暂时无法删除。请切换到其他会话后再试；若仍提示已打开，请先重启 DSH。',
        'error.SUBAGENT_LIVE': '该会话的子代理仍在运行，请等待它结束后再试。',
        'error.UNSUPPORTED_LAYOUT': '该会话使用的存储布局暂不支持安全删除。',
        'error.FILE_DELETE_FAILED': '部分会话文件无法删除。请关闭可能占用这些文件的程序后重试。',
        'error.REGISTRY_CLEANUP_FAILED': '会话文件已删除，但 DSH 未能更新会话索引。请重启 DSH，然后再次删除同一行以清理索引。',
        'error.DELETE_FAILED': '删除会话失败，请重试。',
        'error.NETWORK': '无法连接 DSH 主机。请确认 DSH 仍在运行，然后重试。',
        'error.UNKNOWN': '无法删除该会话。',
      },
    }

    const CSS = `
.dsd-overlay{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.45));backdrop-filter:var(--dsw-mask-blur,blur(2px));animation:dsd-fade .12s ease-out}
.dsd-dialog{box-sizing:border-box;width:min(420px,100%);max-height:100%;overflow:auto;display:flex;flex-direction:column;gap:12px;padding:22px 24px 24px;border-radius:var(--dsw-radius-panel,16px);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent,0 16px 48px rgba(0,0,0,.35));animation:dsd-rise .14s ease-out}
.dsd-head{display:flex;align-items:center;gap:10px}
.dsd-badge{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:50%;color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);flex:none}
.dsd-title{margin:0;font-size:16px;line-height:24px;font-weight:500}
.dsd-desc{margin:0;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary)}
.dsd-target{display:flex;flex-direction:column;gap:2px;min-width:0;padding:10px 12px;border-radius:10px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1)}
.dsd-target-title{font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.dsd-target-id{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.dsd-error{font-size:13px;line-height:20px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
.dsd-status{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsd-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:4px}
.dsd-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:36px;padding:0 14px;border:0;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;cursor:pointer;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3,var(--dsw-alias-border-l2))}
.dsd-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dsd-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dsd-btn:disabled{cursor:not-allowed;opacity:.4}
.dsd-btn-danger:not(:disabled){color:var(--dsw-alias-state-error-primary)}
@keyframes dsd-fade{from{opacity:0}to{opacity:1}}
@keyframes dsd-rise{from{opacity:0;transform:translateY(4px) scale(.985)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.dsd-overlay,.dsd-dialog{animation:none}}
`

    // Pending confirmation is plugin-owned ephemeral UI state. The menu closes
    // before its action runs, so this store keeps the request alive for the
    // always-mounted overlay entry.
    let pending = null
    const listeners = new Set()
    function setPending(next) {
      pending = next
      for (const listener of [...listeners]) listener()
    }
    function subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
    function getPending() {
      return pending
    }

    function TrashGlyph({ size = 16 } = {}) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        'aria-hidden': true, focusable: 'false',
      },
      h('path', {
        d: 'M4.5 7h15M9.25 7V4.75h5.5V7M6.9 7l.75 12.1a1.65 1.65 0 0 0 1.65 1.55h5.4a1.65 1.65 0 0 0 1.65-1.55L17.1 7M10 10.75v6.1M14 10.75v6.1',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }

    return {
      inject: ['contextMenus', 'slots', 'locale', 'sessions'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, 'en', STRINGS.en), 'session-delete: English copy')
        ctx.effect(() => ctx.locale.register(NS, 'zh', STRINGS.zh), 'session-delete: Chinese copy')

        function describeError(code, detail) {
          const known = `error.${code}`
          const text = t(known)
          if (text !== known) return text
          return detail ? `${t('error.DELETE_FAILED')} (${detail})` : t('error.UNKNOWN')
        }

        async function confirmDelete() {
          const current = pending
          if (!current || current.busy) return
          setPending({ ...current, busy: true, error: null })
          let result
          try {
            const response = await fetch(API_PATH, {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({ sessionId: current.target.sessionId }),
            })
            let payload = null
            try { payload = await response.json() } catch { /* non-JSON transport failure */ }
            if (!response.ok || payload?.ok !== true) {
              const code = typeof payload?.code === 'string' ? payload.code : 'DELETE_FAILED'
              const detail = typeof payload?.detail === 'string' ? payload.detail : ''
              throw new Error(describeError(code, detail))
            }
            result = payload
          } catch (error) {
            let message = error instanceof Error ? error.message : String(error)
            if (/failed to fetch|networkerror|load failed/i.test(message)) message = t('error.NETWORK')
            setPending({ ...current, busy: false, error: message })
            return
          }

          setPending(null)
          try { await ctx.sessions.refresh() } catch { /* the host state is already durable */ }
          const title = current.target.displayTitle?.trim() || t('untitled')
          ctx.contextMenus.notify(t('notify.deleted', { title }), true)
          void result
        }

        function ConfirmOverlay() {
          const request = React.useSyncExternalStore(subscribe, getPending, getPending)
          const dialogRef = React.useRef(null)

          React.useEffect(() => {
            if (!request) return undefined
            const onKeyDown = (event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                if (!pending?.busy) setPending(null)
                return
              }
              if (event.key !== 'Tab') return
              const root = dialogRef.current
              if (!root) return
              const focusable = [...root.querySelectorAll('button:not(:disabled)')]
              if (focusable.length === 0) { event.preventDefault(); return }
              const first = focusable[0]
              const last = focusable[focusable.length - 1]
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault()
                last.focus()
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault()
                first.focus()
              }
            }
            document.addEventListener('keydown', onKeyDown, true)
            return () => document.removeEventListener('keydown', onKeyDown, true)
          }, [request !== null])

          if (!request) return null
          const { target, busy, error } = request
          const title = target.displayTitle?.trim() || t('untitled')
          return h(React.Fragment, null,
            h('style', { key: 'dsd-style' }, CSS),
            h('div', {
              className: 'dsd-overlay',
              onMouseDown: (event) => {
                if (event.target === event.currentTarget && !pending?.busy) setPending(null)
              },
            },
            h('div', {
              ref: dialogRef, className: 'dsd-dialog', role: 'dialog', 'aria-modal': 'true',
              'aria-labelledby': 'dsd-title', 'aria-describedby': 'dsd-desc', 'aria-busy': busy,
            },
            h('div', { className: 'dsd-head' },
              h('span', { className: 'dsd-badge', 'aria-hidden': true }, h(TrashGlyph, { size: 18 })),
              h('h2', { id: 'dsd-title', className: 'dsd-title' }, t('dialog.title')),
            ),
            h('p', { id: 'dsd-desc', className: 'dsd-desc' }, t('dialog.desc')),
            h('div', { className: 'dsd-target' },
              h('div', { className: 'dsd-target-title' }, title),
              h('div', { className: 'dsd-target-id' }, target.sessionId),
            ),
            error ? h('div', { className: 'dsd-error', role: 'alert' }, error) : null,
            busy ? h('div', { className: 'dsd-status', role: 'status', 'aria-live': 'polite' }, t('dialog.deleting')) : null,
            h('div', { className: 'dsd-actions' },
              h('button', {
                type: 'button', className: 'dsd-btn', disabled: busy, autoFocus: true,
                onClick: () => { if (!pending?.busy) setPending(null) },
              }, t('dialog.cancel')),
              h('button', {
                type: 'button', className: 'dsd-btn dsd-btn-danger', disabled: busy, onClick: confirmDelete,
              }, t('dialog.confirm')),
            ),
            ),
            ),
          )
        }

        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon', key: ICON_KEY,
        }, TrashGlyph))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'session-delete.confirm', order: 900,
        }, ConfirmOverlay))

        ctx.effect(() => ctx.contextMenus.register({
          id: 'session-delete.action',
          target: 'session',
          order: 650,
          observe: () => [ctx.locale],
          resolve: (target) => [{
            id: 'delete',
            label: t('menu.delete'),
            icon: { key: ICON_KEY },
            danger: true,
            afterContent: true,
            separatorBefore: true,
            run: () => {
              if (pending) return
              setPending({ target: { sessionId: target.sessionId, displayTitle: target.displayTitle }, busy: false, error: null })
            },
          }],
        }), 'session-delete: session menu action')

        ctx.effect(() => () => {
          if (pending) setPending(null)
        }, 'session-delete: pending confirmation')
      },
    }
  },
})
