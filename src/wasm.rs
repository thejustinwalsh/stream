//! Synchronous wire adapter. The host owns state between calls, fills rows
//! starting at buffer(), and reads the same rows after a successful step().
use crate::{Phase, Slot, Ticket};

const CAPACITY: usize = 256;

// All bit patterns from linear memory are valid integers. Decode into Rust
// enums and nonzero tickets only after checking the wire values.
#[repr(C)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Row {
    active: u32,
    pending: u32,
    phase: u32,
    op: u32,
    argument: u32,
    result: u32,
}

const _: () = assert!(size_of::<Row>() == 6 * size_of::<u32>());

impl Row {
    const EMPTY: Self = Self {
        active: 0,
        pending: 0,
        phase: 0,
        op: 0,
        argument: 0,
        result: 0,
    };

    fn apply(&mut self) -> Option<()> {
        let phase = match (self.phase, self.pending) {
            (0, 0) => Phase::Idle,
            (1, 1..) if self.pending != self.active => Phase::Loading,
            (2, 1..) if self.pending != self.active => Phase::Ready,
            (3, 0) if self.active != 0 => Phase::Withdrawing,
            _ => return None,
        };
        let mut slot = Slot {
            active: Ticket::new(self.active),
            pending: Ticket::new(self.pending),
            phase,
        };
        let outcome = match self.op {
            1 => slot.request(Ticket::new(self.argument)?),
            2 => slot.ready(Ticket::new(self.argument)?),
            3 => slot.fail(Ticket::new(self.argument)?),
            4 => slot.reset(),
            5 => slot.remove(),
            6 if self.argument <= 1 => slot.commit(self.argument == 1),
            _ => return None,
        };
        self.active = slot.active().map_or(0, Ticket::get);
        self.pending = slot.pending().map_or(0, Ticket::get);
        self.phase = slot.phase() as u32;
        self.result = outcome as u32;
        Some(())
    }
}

struct Batch {
    rows: [Row; CAPACITY],
    scratch: [Row; CAPACITY],
}

impl Batch {
    const fn new() -> Self {
        Self {
            rows: [Row::EMPTY; CAPACITY],
            scratch: [Row::EMPTY; CAPACITY],
        }
    }

    fn apply(&mut self, count: usize) -> bool {
        if count > CAPACITY {
            return false;
        }
        // Invalid input anywhere in the batch leaves every host row intact.
        for i in 0..count {
            self.scratch[i] = self.rows[i];
            if self.scratch[i].apply().is_none() {
                return false;
            }
        }
        self.rows[..count].copy_from_slice(&self.scratch[..count]);
        true
    }
}

#[cfg(target_arch = "wasm32")]
mod exports {
    use super::*;
    use std::cell::RefCell;
    thread_local! {
        static BATCH: RefCell<Batch> = const { RefCell::new(Batch::new()) };
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn abi() -> u32 {
        1
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn buffer() -> *mut Row {
        BATCH
            .try_with(|batch| {
                batch
                    .try_borrow_mut()
                    .map_or(std::ptr::null_mut(), |mut b| b.rows.as_mut_ptr())
            })
            .unwrap_or(std::ptr::null_mut())
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn step(count: u32) -> u32 {
        BATCH
            .try_with(|batch| {
                batch
                    .try_borrow_mut()
                    .is_ok_and(|mut b| b.apply(count as usize))
                    .into()
            })
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_rows_and_overflow_preserve_every_input() {
        let mut batch = Batch::new();
        batch.rows.fill(Row {
            op: 1,
            argument: u32::MAX,
            ..Row::EMPTY
        });
        assert!(batch.apply(0));
        let initial = batch.rows;
        assert!(!batch.apply(CAPACITY + 1));
        assert_eq!(batch.rows, initial);
        for invalid in [
            Row::EMPTY,
            Row {
                op: 1,
                ..Row::EMPTY
            },
            Row {
                op: 6,
                argument: 2,
                ..Row::EMPTY
            },
            Row {
                op: 4,
                phase: 2,
                ..Row::EMPTY
            },
            Row {
                op: 4,
                phase: 3,
                ..Row::EMPTY
            },
        ] {
            batch.rows[CAPACITY - 1] = invalid;
            let before = batch.rows;
            assert!(!batch.apply(CAPACITY));
            assert_eq!(batch.rows, before);
        }
        batch.rows = initial;
        assert!(batch.apply(CAPACITY));
        assert!(
            batch
                .rows
                .iter()
                .all(|r| r.pending == u32::MAX && r.result == 1)
        );
    }
}
