import { useState } from "react";
import { useAuth } from "@/hooks/useAuth.ts";
import { ConflictPreviewProvider } from "@/contexts/ConflictPreviewProvider.tsx";
import { Calendar } from "@/ui/container/calendar/Calendar.tsx";
import { Chatpanel } from "@/ui/container/Chatpanel.tsx";

export function Top() {
  const { user } = useAuth();
  const [calendarRevision, setCalendarRevision] = useState(0);

  return (
    <ConflictPreviewProvider>
      <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-base-200 lg:flex-row">
        <Chatpanel
          key={user?.id}
          userId={user!.id}
          onEventCreated={() => setCalendarRevision((revision) => revision + 1)}
        />
        <div className="order-1 min-h-0 min-w-0 flex-1 lg:order-2">
          <Calendar revision={calendarRevision} />
        </div>
      </div>
    </ConflictPreviewProvider>
  );
}
