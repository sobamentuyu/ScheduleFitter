import { useEffect, useRef, useState } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import interactionPlugin from "@fullcalendar/interaction";
import jaLocale from "@fullcalendar/core/locales/ja";
import { useCalendar } from "@/hooks/useCalendar.ts";
import { Text } from "@/ui/common/Text.tsx";
import { CalendarToolbar } from "@/ui/container/calendar/Toolbar.tsx";
import { EventDetailPopup } from "@/ui/container/calendar/EventDetailPopup.tsx";
import {
  dayCellClassNames,
  renderDayCell,
  renderDayHeader,
  renderEvent,
  renderSlotLabel,
} from "@/ui/container/calendar/CalendarRenderers.tsx";
import { editEvent } from "@/api/events.ts";
type CalendarProps = {
  revision?: number;
  compactMonth?: boolean;
};
import type { EventDetail } from "@/types/event";

export function Calendar({ revision = 0, compactMonth = false }: CalendarProps) {
  const {
    error,
    loadEvents,
    calendarRef,
    wrapRef,
    title,
    currentView,
    selectedEvent,
    showBackToMonth,
    handleDatesSet,
    handleEventClick,
    handleDateClick,
    closeEventDetail,
    setSelectedEvent,
    onPrev,
    onNext,
    onToday,
    onChangeView,
    onBackToMonth,
    onDeleteEvent,
  } = useCalendar(revision);
  const [monthEventRows, setMonthEventRows] = useState(1);

  useEffect(() => {
    if (currentView !== "dayGridMonth") return;
    const monthBody = wrapRef.current?.querySelector<HTMLElement>(".fc-daygrid-body");
    const scroller = monthBody?.closest<HTMLElement>(".fc-scroller");
    const weeks = monthBody?.querySelector<HTMLTableElement>("table")?.tBodies[0]?.rows.length;
    const dateHeader = monthBody?.querySelector<HTMLElement>(".fc-daygrid-day-top");
    if (!monthBody || !scroller || !weeks || !dateHeader) return;

    monthBody.style.setProperty("--month-weeks", String(weeks));
    const updateRowLimit = () => {
      const eventHeight = Number.parseFloat(
        getComputedStyle(monthBody).getPropertyValue("--month-event-height"),
      );
      if (!eventHeight) return;

      // The calendar needs one line for the overflow link when more events exist.
      const weekHeight = Math.floor(scroller.clientHeight / weeks);
      monthBody.style.setProperty("--month-week-height", `${weekHeight}px`);
      const availableHeight = weekHeight - dateHeader.offsetHeight - 2;
      setMonthEventRows(Math.max(1, Math.floor(availableHeight / eventHeight)));
    };

    const observer = new ResizeObserver(updateRowLimit);
    observer.observe(scroller);
    observer.observe(dateHeader);
    return () => {
      observer.disconnect();
      monthBody.style.removeProperty("--month-weeks");
      monthBody.style.removeProperty("--month-week-height");
    };
  }, [compactMonth, currentView, title, wrapRef]);
  const capCompactEvents = compactMonth && monthEventRows >= 4;
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const stopOverflowActivation = (e: React.MouseEvent | React.KeyboardEvent) => {
    // Stop activation before FullCalendar's more-link handler opens its popover.
    if (currentView !== "dayGridMonth") return;
    if (!(e.target instanceof Element) || !e.target.closest(".fc-daygrid-more-link")) return;
    if ("key" in e && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    if (!touchStart.current || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - touchStart.current.x;
    const dy = e.changedTouches[0].clientY - touchStart.current.y;
    touchStart.current = null;
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy)) return;
    if (dx > 0) onPrev();
    else onNext();
  };
  const toDateStr = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const handleSave = async (updated: EventDetail) => {
    if (!updated.start || !updated.end) {
      throw new Error("イベントの開始日時と終了日時が必要です。");
    }
    const calendar = calendarRef.current?.getApi();
    const fcEvent = calendar?.getEventById(String(updated.id));
    if (fcEvent) {
      // 先にカレンダーの表示を書き換える
      fcEvent.setProp("title", updated.title);
      fcEvent.setDates(updated.start, updated.end, { allDay: updated.allDay });
      fcEvent.setExtendedProp("description", updated.description);
      fcEvent.setExtendedProp("location", updated.location);
      fcEvent.setExtendedProp("category", updated.category);
    }
    try {
      await editEvent({
        ...updated,
        start_at: updated.allDay
          ? toDateStr(updated.start)
          : updated.start.toISOString(),
        end_at: updated.allDay
          ? toDateStr(updated.end)
          : updated.end.toISOString(),
        all_day: updated.allDay,
      });
      setSelectedEvent(updated);
    } catch (e) {
      console.error("save failed:", e);
      calendar?.refetchEvents();
      throw e;
    }
  };

  return (
    <div data-compact-month={compactMonth || undefined} className="sf-calendar flex h-full min-h-0 min-w-0 w-full flex-1 flex-col bg-base-100 p-3 pr-2 md:p-4 md:pr-3">
      {error && (
        <div role="alert" className="alert alert-error mb-3 shrink-0">
          <Text as="span" size="sm">
            {error}
          </Text>
        </div>
      )}

      <CalendarToolbar
        title={title}
        currentView={currentView}
        showBackToMonth={showBackToMonth}
        onPrev={onPrev}
        onNext={onNext}
        onToday={onToday}
        onChangeView={onChangeView}
        onBackToMonth={onBackToMonth}
      />

      <div
        onClickCapture={stopOverflowActivation}
        onKeyDownCapture={stopOverflowActivation}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        ref={wrapRef}
        className="min-h-0 flex-1 overflow-hidden"
      >
        <FullCalendar
          ref={calendarRef}
          plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]}
          initialView="dayGridMonth"
          headerToolbar={false}
          locale={jaLocale}
          height="100%"
          expandRows
          fixedWeekCount={false}
          slotLabelFormat={{
            hour: "numeric",
            minute: "2-digit",
            hour12: false,
            omitZeroMinute: true,
          }}
          eventDisplay="block"
          views={{
            dayGridMonth: {
              dayMaxEvents: capCompactEvents ? 3 : false,
              dayMaxEventRows: capCompactEvents ? false : monthEventRows,
              moreLinkContent: () => "…",
              moreLinkHint: (count: number) => `ほか${count}件の予定`,
              moreLinkDidMount: ({ el }: { el: HTMLElement }) => {
                el.removeAttribute("tabindex");
                el.removeAttribute("aria-expanded");
                el.removeAttribute("aria-controls");
              },
            },
            timeGridWeek: { displayEventTime: false },
            timeGridDay: { displayEventTime: false },
          }}
          events={loadEvents}
          datesSet={handleDatesSet}
          eventClick={handleEventClick}
          dateClick={handleDateClick}
          dayHeaderClassNames="bg-primary py-2"
          dayCellClassNames={dayCellClassNames}
          eventClassNames="cursor-pointer font-medium"
          moreLinkClassNames="mx-1.5"
          dayCellContent={renderDayCell}
          dayHeaderContent={renderDayHeader}
          eventContent={renderEvent}
          slotLabelContent={renderSlotLabel}
          editable={false}
        />
      </div>

      <EventDetailPopup
        event={selectedEvent}
        onClose={closeEventDetail}
        onDelete={onDeleteEvent}
        onSave={handleSave}
      />
    </div>
  );
}
