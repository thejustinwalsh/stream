use stream::{Outcome::*, Phase, Slot, Ticket};

#[test]
fn a_survives_when_c_supersedes_ready_b_then_fails() {
    let [a, b, c] = [1, 2, 3].map(|t| Ticket::new(t).unwrap());
    let mut slot = Slot::default();
    slot.request(a);
    slot.ready(a);
    assert_eq!(slot.commit(true), Installed);
    slot.request(b);
    slot.ready(b);
    assert_eq!(slot.commit(false), Ignored);
    slot.request(c);
    assert_eq!(slot.fail(b), Ignored);
    assert_eq!(slot.fail(c), Accepted);
    assert_eq!(slot.ready(b), Ignored);
    assert_eq!(slot.commit(true), Ignored);
    assert_eq!(slot.phase(), Phase::Idle);
    assert_eq!(slot.active(), Some(a));
}

#[test]
fn fresh_request_survives_stale_results_and_repeated_barriers() {
    let [first, second] = [1, u32::MAX].map(|t| Ticket::new(t).unwrap());
    let mut slot = Slot::default();
    slot.request(first);
    slot.reset();
    slot.request(second);
    assert_eq!(slot.ready(first), Ignored);
    assert_eq!(slot.pending(), Some(second));
    assert_eq!(slot.ready(second), Accepted);
    assert_eq!(slot.fail(second), Ignored);
    assert_eq!(slot.commit(false), Ignored);
    assert_eq!(slot.phase(), Phase::Ready);
    assert_eq!(slot.commit(true), Installed);
    assert_eq!(slot.commit(true), Ignored);
    slot.remove();
    assert_eq!(slot.commit(false), Ignored);
    assert_eq!(slot.active(), Some(second));
    slot.reset();
    assert_eq!(slot.commit(true), Ignored);
    assert_eq!(slot.active(), Some(second));
    slot.remove();
    assert_eq!(slot.commit(true), Removed);
    assert_eq!(slot.commit(true), Ignored);
    assert_eq!(slot, Slot::default());
}

#[test]
fn native_trace_matches_the_wasm_reference() {
    // xorshift32 selects an event, a current or stale completion, and a veto.
    // The rolling digest covers all three state words and the outcome per step.
    let mut seed = 0x1234_5678_u32;
    let mut digest = 2_166_136_261_u32;
    let mut slot = Slot::default();
    for i in 1..=65_536 {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        let fresh = Ticket::new(i).unwrap();
        let completion = if seed & 16 == 0 {
            slot.pending().unwrap_or(fresh)
        } else {
            fresh
        };
        let outcome = match seed & 15 {
            0..=2 => slot.request(fresh),
            3..=6 => slot.ready(completion),
            7 => slot.fail(completion),
            8 => slot.reset(),
            9 => slot.remove(),
            _ => slot.commit(seed & 32 != 0),
        };
        for word in [
            slot.active().map_or(0, Ticket::get),
            slot.pending().map_or(0, Ticket::get),
            slot.phase() as u32,
            outcome as u32,
        ] {
            digest = (digest ^ word).wrapping_mul(16_777_619);
        }
    }
    assert_eq!(digest, 0xe6f0_2b81);
}
