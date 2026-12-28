'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { SidebarFrame, TopbarFrame } from './WorkspaceFrames';

export type WorkspaceNavigationItem = {
  href: string;
  label: string;
  icon: string;
  badge?: number;
  children?: WorkspaceNavigationItem[];
};
type Navigation = { label: string; items: WorkspaceNavigationItem[] }[];

const sidebarChange = 'workspace-sidebar-change';

function subscribeSidebar(callback: () => void) {
  window.addEventListener('storage', callback);
  window.addEventListener(sidebarChange, callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener(sidebarChange, callback);
  };
}

function stripQuery(href: string) {
  const idx = href.indexOf('?');
  return idx === -1 ? href : href.slice(0, idx);
}

function getPhaseParam(href: string): string | null {
  const idx = href.indexOf('?');
  if (idx === -1) return null;
  return new URLSearchParams(href.slice(idx + 1)).get('phase');
}

export default function WorkspaceShell({ brand, logo, home, title, navigation, activeHref, controls, footerSlot, children, labels }: {
  brand: string;
  logo?: string | null;
  home: string;
  title: string;
  navigation: Navigation;
  activeHref: string;
  controls: ReactNode;
  footerSlot?: ReactNode;
  children: ReactNode;
  labels: { navigation: string; menu: string; close: string; collapse: string; expand: string };
}) {
  const activePath = stripQuery(activeHref);
  const homePath = stripQuery(home);
  const phaseSplitPaths = new Set<string>();
  for (const group of navigation) {
    for (const item of group.items) {
      if (getPhaseParam(item.href) !== null) {
        phaseSplitPaths.add(stripQuery(item.href));
      }
      if (item.children) {
        for (const child of item.children) {
          if (getPhaseParam(child.href) !== null) {
            phaseSplitPaths.add(stripQuery(child.href));
          }
        }
      }
    }
  }

  function isItemActive(href: string): boolean {
    const itemPath = stripQuery(href);
    if (itemPath === activePath && phaseSplitPaths.has(itemPath)) {
      return (getPhaseParam(href) ?? '1') === (getPhaseParam(activeHref) ?? '1');
    }
    return (
      href === activeHref ||
      itemPath === activePath ||
      (itemPath !== homePath && activePath.startsWith(itemPath + '/'))
    );
  }
  const [drawerOpen, setDrawerOpen] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const preference = `workspace-sidebar:${home.split('?')[0]}`;

  const collapsed = useSyncExternalStore(
    subscribeSidebar,
    () => localStorage.getItem(preference) === 'collapsed',
    () => false,
  );

  useEffect(() => {
    if (!drawerOpen) return;
    close.current?.focus();
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setDrawerOpen(false);
        menu.current?.focus();
      }
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [drawerOpen]);

  function closeDrawer() {
    setDrawerOpen(false);
    menu.current?.focus();
  }

  function toggleCollapse() {
    localStorage.setItem(preference, collapsed ? 'expanded' : 'collapsed');
    window.dispatchEvent(new Event(sidebarChange));
  }

  return (
    <div className="app-layout app-layout--workspace" data-sidebar-collapsed={collapsed}>
      <SidebarFrame isOpen={drawerOpen}>
        <div className="sidebar-brand">
          <Link href={home} aria-label={brand} onClick={closeDrawer}>
            {logo ? <Image className="workspace-brand-logo" src={logo} alt="" width={96} height={96} unoptimized /> :
              <span aria-hidden="true" className="material-icons-outlined">account_balance</span>}
            <span className="workspace-nav-label">{brand}</span>
          </Link>
          <button ref={close} type="button" className="btn btn-ghost workspace-mobile-menu" aria-label={labels.close} onClick={closeDrawer}>
            <span aria-hidden="true" className="material-icons-outlined">close</span>
          </button>
        </div>
        <nav className="sidebar-nav" aria-label={labels.navigation}>
          {navigation.map((group) => (
            <details key={group.label} open>
              <summary className="nav-section">{group.label}</summary>
              {group.items.map((item) => {
                if (item.children && item.children.length > 0) {
                  const anyChildActive = item.children.some((child) => isItemActive(child.href));
                  return (
                    <details key={item.href} className="workspace-nav-group" open>
                      <summary className={anyChildActive ? 'workspace-nav-parent is-active-group' : 'workspace-nav-parent'}>
                        <span className="material-icons-outlined" aria-hidden="true">{item.icon}</span>
                        <span className="workspace-nav-label">{item.label}</span>
                        <span className="material-icons-outlined workspace-nav-chevron" aria-hidden="true">expand_more</span>
                      </summary>
                      <div className="workspace-nav-children">
                        {item.children.map((child) => {
                          const childActive = isItemActive(child.href);
                          return (
                            <Link
                              key={child.href}
                              href={child.href}
                              className={childActive ? 'active' : undefined}
                              aria-current={childActive ? 'page' : undefined}
                              aria-label={child.label}
                              onClick={closeDrawer}
                            >
                              <span className="material-icons-outlined" aria-hidden="true">{child.icon}</span>
                              <span className="workspace-nav-label">{child.label}</span>
                              {typeof child.badge === 'number' && child.badge > 0 && (
                                <span className="nav-badge workspace-nav-label">{child.badge}</span>
                              )}
                            </Link>
                          );
                        })}
                      </div>
                    </details>
                  );
                }
                const isActive = isItemActive(item.href);
                return (
                  <Link key={item.href} href={item.href} className={isActive ? 'active' : undefined}
                    aria-current={isActive ? 'page' : undefined} aria-label={item.label} onClick={closeDrawer}>
                    <span className="material-icons-outlined" aria-hidden="true">{item.icon}</span>
                    <span className="workspace-nav-label">{item.label}</span>
                    {typeof item.badge === 'number' && item.badge > 0 && (
                      <span className="nav-badge workspace-nav-label">{item.badge}</span>
                    )}
                  </Link>
                );
              })}
            </details>
          ))}
        </nav>
        <div className="sidebar-footer">
          {footerSlot}
          <button type="button" className="btn btn-ghost workspace-sidebar-toggle"
            aria-label={collapsed ? labels.expand : labels.collapse} aria-pressed={collapsed} onClick={toggleCollapse}>
            <span className="material-icons-outlined" aria-hidden="true">{collapsed ? 'chevron_right' : 'chevron_left'}</span>
            <span className="workspace-nav-label">{labels.collapse}</span>
          </button>
        </div>
      </SidebarFrame>
      {drawerOpen && <button type="button" className="workspace-drawer-overlay" aria-label={labels.close} onClick={closeDrawer} tabIndex={-1} />}
      <main className="main-content">
        <TopbarFrame heading={<>
          <button ref={menu} type="button" className="btn btn-ghost workspace-mobile-menu" aria-controls="sidebar"
            aria-label={labels.menu} aria-expanded={drawerOpen} onClick={() => setDrawerOpen(!drawerOpen)}>
            <span aria-hidden="true" className="material-icons-outlined">menu</span>
          </button>
          <nav aria-label={labels.navigation} className="breadcrumb"><span aria-current="page">{title}</span></nav>
        </>} controls={controls} />
        <div className="page-content">{children}</div>
      </main>
    </div>
  );
}
