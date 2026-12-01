"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { AIModelOption } from "@ai-planning-platform/shared";

const RECENT_MODEL_LIMIT = 10;
const MENU_MAX_HEIGHT = 420;
const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 4;

interface PlanningModelSelectProps {
  id: string;
  models: AIModelOption[];
  selectedModel: string;
  recommendedModel?: string;
  disabled?: boolean;
  loading?: boolean;
  onChange: (model: string) => void;
}

function getMenuItems(menu: HTMLDivElement) {
  return Array.from(menu.querySelectorAll("button"));
}

function positionMenu(trigger: HTMLButtonElement, menu: HTMLDivElement) {
  const anchor = trigger.getBoundingClientRect();
  const viewport = window.visualViewport;
  const left = (viewport?.offsetLeft ?? 0) + VIEWPORT_MARGIN;
  const top = (viewport?.offsetTop ?? 0) + VIEWPORT_MARGIN;
  const right = left + (viewport?.width ?? document.documentElement.clientWidth) - 2 * VIEWPORT_MARGIN;
  const bottom = top + (viewport?.height ?? window.innerHeight) - 2 * VIEWPORT_MARGIN;
  const width = Math.max(0, Math.min(anchor.width, right - left));
  const below = bottom - anchor.bottom - TRIGGER_GAP;
  const above = anchor.top - TRIGGER_GAP - top;
  const openAbove = below < MENU_MAX_HEIGHT && above > below;

  menu.style.left = `${Math.max(left, Math.min(anchor.left, right - width))}px`;
  menu.style.width = `${width}px`;
  menu.style.top = `${openAbove ? anchor.top - TRIGGER_GAP : anchor.bottom + TRIGGER_GAP}px`;
  menu.style.transform = openAbove ? "translateY(-100%)" : "";
  menu.style.maxHeight = `${Math.max(0, Math.min(MENU_MAX_HEIGHT, openAbove ? above : below))}px`;
}

function focusMenuItem(menu: HTMLDivElement, item?: HTMLButtonElement) {
  if (!item) return;
  item.focus({ preventScroll: true });
  const bounds = item.getBoundingClientRect();
  const top = menu.getBoundingClientRect().top + menu.clientTop;
  const bottom = top + menu.clientHeight;
  if (bounds.top < top) menu.scrollTop -= top - bounds.top;
  else if (bounds.bottom > bottom) menu.scrollTop += bounds.bottom - bottom;
}

export function PlanningModelSelect({
  id, models, selectedModel, recommendedModel, disabled, loading, onChange,
}: PlanningModelSelectProps) {
  const [open, setOpen] = useState(false);
  const [showOlder, setShowOlder] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<number | null>(null);
  const olderCount = Math.max(0, models.length - RECENT_MODEL_LIMIT);
  const unavailable = disabled || !models.length;
  const menuVisible = open && !unavailable;
  const menuId = `${id}-menu`;
  const valueId = `${id}-value`;
  const selected = models.find((model) => model.id === selectedModel);
  const labelFor = (model: AIModelOption) => model.id === recommendedModel ? `${model.label} · 추천` : model.label;
  const placeholder = loading ? "모델 목록을 불러오는 중" : !models.length ? "사용 가능한 모델 없음" : "모델 선택";
  const value = selected ? labelFor(selected) : selectedModel ? `${selectedModel} · 사용 불가` : placeholder;

  useLayoutEffect(() => {
    const anchor = trigger.current;
    const popup = menu.current;
    if (!menuVisible || !anchor || !popup) return;

    positionMenu(anchor, popup);
    if (popup.showPopover) {
      popup.setAttribute("popover", "manual");
      popup.showPopover();
    }
    const viewport = window.visualViewport;
    let frame = 0;
    const updatePosition = (event: Event) => {
      if (event.target === popup || frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        positionMenu(anchor, popup);
      });
    };
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    viewport?.addEventListener("scroll", updatePosition);
    viewport?.addEventListener("resize", updatePosition);
    return () => {
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
      viewport?.removeEventListener("scroll", updatePosition);
      viewport?.removeEventListener("resize", updatePosition);
      window.cancelAnimationFrame(frame);
      if (popup.hidePopover && popup.matches(":popover-open")) popup.hidePopover();
    };
  }, [menuVisible]);

  useEffect(() => {
    if (menu.current && pendingFocus.current !== null) {
      focusMenuItem(menu.current, getMenuItems(menu.current).at(pendingFocus.current));
      pendingFocus.current = null;
    }
  }, [menuVisible, showOlder]);

  useEffect(() => {
    if (!menuVisible) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !trigger.current?.parentElement?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [menuVisible]);

  function closeMenu() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  function openMenu(index: number) {
    if (menu.current) {
      focusMenuItem(menu.current, getMenuItems(menu.current).at(index));
    } else {
      pendingFocus.current = index;
      setOpen(true);
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = getMenuItems(event.currentTarget);
    const focusedIndex = items.findIndex((item) => item === document.activeElement);
    const direction = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (focusedIndex + direction + items.length) % items.length;
    focusMenuItem(event.currentTarget, items[nextIndex]);
  }

  return <div className="planning-model-select" onBlur={(event) => {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <button ref={trigger} id={id} className="planning-model-select__trigger" type="button" disabled={unavailable}
      aria-haspopup="menu" aria-expanded={menuVisible} aria-controls={menuVisible ? menuId : undefined} aria-describedby={valueId}
      onClick={() => menuVisible ? closeMenu() : openMenu(0)} onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        openMenu(event.key === "ArrowDown" ? 0 : -1);
      }}>
      <span id={valueId}>{value}</span>
    </button>
    {menuVisible ? <div ref={menu} id={menuId} role="menu" aria-labelledby={id}
      className="planning-model-select__menu" onKeyDown={handleMenuKeyDown}>
      {(showOlder ? models : models.slice(0, RECENT_MODEL_LIMIT)).map((model) => (
        <button key={model.id} type="button" role="menuitemradio" aria-checked={model.id === selectedModel} tabIndex={-1}
          onClick={() => {
            closeMenu();
            onChange(model.id);
          }}>
          {labelFor(model)}
        </button>
      ))}
      {olderCount > 0 ? <button type="button" role="menuitem" tabIndex={-1} className="planning-model-select__more"
        onClick={() => {
          pendingFocus.current = showOlder ? -1 : RECENT_MODEL_LIMIT;
          setShowOlder(!showOlder);
        }}>
        {showOlder ? "이전 모델 접기" : `이전 모델 ${olderCount}개 더 보기`}
      </button> : null}
    </div> : null}
  </div>;
}
