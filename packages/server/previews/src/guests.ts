export interface GuestRules {
  readonly atOnce: number;
  readonly waiting: number;
  readonly patienceMs: number;
}

export interface Guests {
  enter(place: string): Promise<(() => void) | null>;
}

interface Room {
  inside: number;
  readonly line: ((free: boolean) => void)[];
}

export function createGuests({ atOnce, waiting, patienceMs }: GuestRules): Guests {
  const rooms = new Map<string, Room>();

  const leaver = (place: string, room: Room): (() => void) => {
    let left = false;
    return () => {
      if (left) {
        return;
      }
      left = true;
      const next = room.line.shift();
      if (next !== undefined) {
        next(true);
        return;
      }
      room.inside -= 1;
      if (room.inside === 0) {
        rooms.delete(place);
      }
    };
  };

  return {
    async enter(place) {
      const room = rooms.get(place) ?? { inside: 0, line: [] };
      rooms.set(place, room);
      if (room.inside < atOnce) {
        room.inside += 1;
        return leaver(place, room);
      }
      if (room.line.length >= waiting) {
        return null;
      }
      const free = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          room.line.splice(room.line.indexOf(called), 1);
          resolve(false);
        }, patienceMs);
        const called = (now: boolean): void => {
          clearTimeout(timer);
          resolve(now);
        };
        room.line.push(called);
      });
      return free ? leaver(place, room) : null;
    },
  };
}
