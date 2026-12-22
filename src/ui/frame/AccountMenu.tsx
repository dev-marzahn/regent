"use client";

import { STOP_APP, stopApp } from "./stopApp";
import { useRef, useState } from "react";
import LanguageSwitcher from "@/shared/components/LanguageSwitcher";
import { ConfirmDialog } from "../Dialog";
import { APP_CONFIG } from "@/shared/constants/config";
import { Icon } from "../Icon";
import { Popover, MenuItem, MenuSeparator } from "../Popover";
import { VersionWithTag } from "../BuildTag";
import { Tag } from "../Tag";
import { cn } from "../cn";
import { RailTooltip } from "./Tooltip";
import { SETTINGS_HREF } from "./nav";
import { logout, type AuthInfo } from "./useFrameData";
import { useUpdate } from "./useUpdate";

type Modal = null | "language" | "shutdown";

export function AccountMenu({
  auth,
  active,
  side = "right",
}: {
  auth: AuthInfo;
  active: boolean;
  side?: "right" | "bottom-end";
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [modal, setModal] = useState<Modal>(null);
  const [shuttingDown, setShuttingDown] = useState(false);
  const update = useUpdate().info?.update;
  const sso = auth.displayName && (auth.loginMethod === "OIDC" || auth.loginMethod === "SAML");
  const openModal = (m: Modal) => {
    setOpen(false);
    setModal(m);
  };

  return (
    <>
      <RailTooltip label="Settings & account">
        <button
          ref={ref}
          type="button"
          aria-label="Settings & account"
          onClick={() => setOpen((v) => !v)}
          className={cn(
            "grid size-9 place-items-center rounded-lg transition-colors",
            active || open
              ? "bg-surface text-accent shadow-sm ring-1 ring-border dark:bg-surface-2 dark:ring-0"
              : "text-text-muted hover:bg-surface-2 hover:text-text",
          )}
        >
          <Icon name="settings" size={19} filled={active} />
        </button>
      </RailTooltip>

      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={ref}
        side={side}
        className="w-[calc(var(--space-32)*8)]"
      >
        <div className="px-(--space-12) py-(--space-8)">
          <div className="text-label-medium">{APP_CONFIG.name}</div>
          <div>
            <VersionWithTag
              version={APP_CONFIG.version}
              versionClassName="font-mono text-body-small text-text-muted"
            />
          </div>
          {update && (
            <a
              role="menuitem"
              href={update.url}
              target="_blank"
              rel="noopener noreferrer"
              className="ui-control my-(--space-2) flex min-h-(--ui-target) items-center gap-(--space-4) rounded-small text-body-small text-accent-text hover:underline"
            >
              <Icon name="arrow_upward" size={16} />v{update.version} available
            </a>
          )}
          {APP_CONFIG.forkedFrom && (
            <div className="text-body-small text-text-muted">
              based on 9router {APP_CONFIG.forkedFrom.version}
            </div>
          )}
          {sso && (
            <div
              className="mt-(--space-6) flex items-center gap-(--space-6) text-body-medium text-text-muted"
              title={auth.displayName}
            >
              <Icon name="person" size={16} className="text-accent" />
              <span className="truncate">{auth.displayName}</span>
              <Tag tone="accent">{auth.loginMethod}</Tag>
            </div>
          )}
        </div>
        <MenuSeparator />
        <MenuItem icon="tune" href={SETTINGS_HREF} onClick={() => setOpen(false)}>
          Settings
        </MenuItem>
        <MenuItem icon="language" onClick={() => openModal("language")}>
          Language
        </MenuItem>
        <MenuSeparator />
        <MenuItem icon="power_settings_new" danger onClick={() => openModal("shutdown")}>
          Stop Elizabeth&rsquo;s Proxy
        </MenuItem>
        <MenuItem
          icon="logout"
          danger
          onClick={() => {
            setOpen(false);
            void logout();
          }}
        >
          Log out
        </MenuItem>
      </Popover>

      <LanguageSwitcher hideTrigger isOpen={modal === "language"} onClose={() => setModal(null)} />
      <ConfirmDialog
        open={modal === "shutdown"}
        onClose={() => setModal(null)}
        onConfirm={async () => {
          setShuttingDown(true);
          await stopApp();
          setShuttingDown(false);
          setModal(null);
        }}
        title={STOP_APP.title}
        message={STOP_APP.message}
        confirmText={STOP_APP.confirm}
        confirmIcon="power_settings_new"
        cancelText="Cancel"
        variant="danger"
        loading={shuttingDown}
      />
    </>
  );
}
