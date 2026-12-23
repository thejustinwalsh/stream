//! One slot represents one complete unit of activation. The host holds the
//! resources, assigns fresh tickets, and chooses the barrier for each commit.
//!
//! ```
//! use stream::{Slot, Ticket, Outcome};
//! let mut road = Slot::default();
//! let next = Ticket::new(1).unwrap();
//! road.request(next);
//! road.ready(next);
//! assert_eq!(road.commit(false), Outcome::Ignored);
//! assert_eq!(road.active(), None);
//! assert_eq!(road.commit(true), Outcome::Installed);
//! assert_eq!(road.active(), Some(next));
//! ```

#[cfg(any(target_arch = "wasm32", test))]
mod wasm;

/// A unique request incarnation. Never recycle while late completions can arrive.
pub type Ticket = std::num::NonZeroU32;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u32)]
pub enum Phase {
    #[default]
    Idle = 0,
    Loading = 1,
    Ready = 2,
    Withdrawing = 3,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Outcome {
    Ignored = 0,
    Accepted = 1,
    Installed = 2,
    Removed = 3,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Slot {
    active: Option<Ticket>,
    pending: Option<Ticket>,
    phase: Phase,
}

impl Slot {
    pub fn active(&self) -> Option<Ticket> {
        self.active
    }

    pub fn pending(&self) -> Option<Ticket> {
        self.pending
    }

    pub fn phase(&self) -> Phase {
        self.phase
    }

    /// Supersedes previous work immediately, even when the old candidate is ready.
    pub fn request(&mut self, ticket: Ticket) -> Outcome {
        if self.active == Some(ticket) || self.pending == Some(ticket) {
            return Outcome::Ignored;
        }
        self.pending = Some(ticket);
        self.phase = Phase::Loading;
        Outcome::Accepted
    }

    pub fn ready(&mut self, ticket: Ticket) -> Outcome {
        if self.phase != Phase::Loading || self.pending != Some(ticket) {
            return Outcome::Ignored;
        }
        self.phase = Phase::Ready;
        Outcome::Accepted
    }

    pub fn fail(&mut self, ticket: Ticket) -> Outcome {
        if self.phase != Phase::Loading || self.pending != Some(ticket) {
            return Outcome::Ignored;
        }
        self.reset()
    }

    /// Cancel pending work, retaining the active resource.
    pub fn reset(&mut self) -> Outcome {
        self.pending = None;
        self.phase = Phase::Idle;
        Outcome::Accepted
    }

    /// Schedule a voluntary withdrawal at the next permitted barrier.
    pub fn remove(&mut self) -> Outcome {
        self.reset();
        if self.active.is_some() {
            self.phase = Phase::Withdrawing;
        }
        Outcome::Accepted
    }

    /// Only this method changes the active ticket. A veto preserves readiness.
    pub fn commit(&mut self, allowed: bool) -> Outcome {
        if !allowed {
            return Outcome::Ignored;
        }
        let result = match self.phase {
            Phase::Ready => Outcome::Installed,
            Phase::Withdrawing => Outcome::Removed,
            _ => return Outcome::Ignored,
        };
        self.active = self.pending.take();
        self.phase = Phase::Idle;
        result
    }
}
