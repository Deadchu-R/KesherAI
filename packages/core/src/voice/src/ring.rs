//! The lock-free single-producer single-consumer ring buffer, one per audio direction.
//!
//! The capture thread writes mic frames here and the engine thread reads them; the engine writes
//! TTS frames here and the render thread reads them. Neither side ever takes a lock, and neither
//! ever allocates after construction, so a slow consumer can never stall the producer's clock —
//! which is what keeps the 10 ms loop from drifting.
//!
//! The layout is the usual one: a power-of-two slot array, a write index the producer owns and a
//! read index the consumer owns, each on its own cache line (padded) so the two never ping-pong.
//! Capacity is rounded up to a power of two so the index wrap is a mask, not a modulo. A full ring
//! is reported, never blocked on: the engine drops the oldest render frame on the output side and
//! counts a miss on the capture side, so the loop keeps its 10 ms tick.

use std::alloc::{Layout, alloc, dealloc};
use std::marker::PhantomData;
use std::sync::atomic::{AtomicUsize, Ordering};

/// One cache line, in bytes. Padding to this keeps the two indices off each other's line.
const CACHE_LINE: usize = 64;

/// A write index and a read index, each padded to its own cache line so producer and consumer
/// never share a line (false sharing would cost the loop its timing).
#[repr(align(64))]
struct PaddedIndex(AtomicUsize);

/// The ring's slot storage: fixed-size chunks, a power-of-two count, raw bytes on the heap.
struct Slots {
    data: *mut u8,
    slot: usize,
    mask: usize,
}

unsafe impl Send for Slots {}
unsafe impl Sync for Slots {}

impl Slots {
    fn new(slots: usize, slot: usize) -> Slots {
        let layout = Layout::array::<u8>(slots * slot).expect("ring layout");
        // Safety: layout is non-zero (slots >= 2, slot >= 1) and the pointer is never aliased.
        let data = unsafe { alloc(layout) };
        if data.is_null() {
            panic!("kesher-voice-core: ring allocation failed");
        }
        Slots { data, slot, mask: slots - 1 }
    }
}

impl Drop for Slots {
    fn drop(&mut self) {
        let layout = Layout::array::<u8>(self.slot * (self.mask + 1)).expect("ring layout");
        // Safety: same layout as the allocation, dropped once.
        unsafe { dealloc(self.data as *mut u8, layout) };
    }
}

/// A lock-free single-producer single-consumer ring of fixed-size chunks.
///
/// `S` is the chunk type (for the engine, `chunk::Chunk`, a fixed array of 160 samples). Build it
/// once, hand [`Ring::producer`] to the filling thread and [`Ring::consumer`] to the draining one;
/// both ends are `Send` so they can move onto their threads, and the ring itself is `Sync` so it
/// can be shared. Neither end ever allocates or locks.
pub struct Ring<S: Copy> {
    slots: Slots,
    write: PaddedIndex,
    read: PaddedIndex,
    _marker: PhantomData<S>,
}

// Safety: the producer writes only `write` and the slots below it; the consumer writes only
// `read` and the slots above it. Each index is on its own cache line and the slot array is read
// and written through disjoint indices, so no two threads ever touch the same byte.
unsafe impl<S: Copy + Send> Send for Ring<S> {}
unsafe impl<S: Copy + Send> Sync for Ring<S> {}

/// Round `n` up to the next power of two (at least 2, so a full ring is never read as empty).
fn round_up_pow2(n: usize) -> usize {
    let mut p = 2;
    while p < n {
        p *= 2;
    }
    p
}

impl<S: Copy> Ring<S> {
    /// A ring that holds at least `capacity` chunks of `S`.
    pub fn new(capacity: usize) -> Ring<S> {
        let slot = std::mem::size_of::<S>();
        let slots = round_up_pow2(capacity.max(2));
        Ring {
            slots: Slots::new(slots, slot),
            write: PaddedIndex(AtomicUsize::new(0)),
            read: PaddedIndex(AtomicUsize::new(0)),
            _marker: PhantomData,
        }
    }

    /// How many chunks the ring holds.
    pub fn capacity(&self) -> usize {
        self.slots.mask + 1
    }

    /// The producer end: a view that can only push. Move it onto the filling thread.
    pub fn producer(&self) -> Producer<'_, S> {
        Producer { ring: self }
    }

    /// The consumer end: a view that can only pop. Move it onto the draining thread.
    pub fn consumer(&self) -> Consumer<'_, S> {
        Consumer { ring: self }
    }
}

/// The push side of a [`Ring`]. Holds one chunk at a time; never blocks, never allocates.
pub struct Producer<'a, S: Copy> {
    ring: &'a Ring<S>,
}

/// The read side of a [`Ring`].
pub struct Consumer<'a, S: Copy> {
    ring: &'a Ring<S>,
}

impl<S: Copy> Producer<'_, S> {
    /// Push one chunk. Returns `false` when the ring is full — the caller decides (the engine
    /// drops the oldest render frame on the output side), it never waits.
    pub fn push(&mut self, chunk: &S) -> bool {
        let write = self.ring.write.0.load(Ordering::Relaxed);
        let read = self.ring.read.0.load(Ordering::Acquire);
        if write.wrapping_sub(read) >= self.ring.slots.mask + 1 {
            return false; // full
        }
        let offset = (write & self.ring.slots.mask) * self.ring.slots.slot;
        // Safety: only this thread writes `write`; the slot at this index is owned by the producer
        // until `write` moves past it, and the consumer only reads slots below `read`.
        unsafe {
            std::ptr::copy_nonoverlapping(chunk as *const S as *const u8, self.ring.slots.data.add(offset), self.ring.slots.slot);
        }
        // Publish: a release store so the consumer sees the slot's bytes, not just the index.
        self.ring.write.0.store(write.wrapping_add(1), Ordering::Release);
        true
    }

    /// How many chunks are waiting to be read.
    pub fn len(&self) -> usize {
        let write = self.ring.write.0.load(Ordering::Relaxed);
        let read = self.ring.read.0.load(Ordering::Acquire);
        write.wrapping_sub(read) as usize
    }

    /// Whether the ring holds nothing.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl<S: Copy> Consumer<'_, S> {
    /// Read one chunk into `out`. Returns `false` when the ring is empty — the engine then feeds
    /// silence and counts the miss, so the loop never stalls.
    pub fn pop(&mut self, out: &mut S) -> bool {
        let read = self.ring.read.0.load(Ordering::Relaxed);
        let write = self.ring.write.0.load(Ordering::Acquire);
        if read == write {
            return false; // empty
        }
        let offset = (read & self.ring.slots.mask) * self.ring.slots.slot;
        // Safety: only this thread writes `read`; the slot at this index was published by the
        // producer (release store on `write`) and is not overwritten until `write` wraps to it.
        unsafe {
            std::ptr::copy_nonoverlapping(self.ring.slots.data.add(offset), out as *mut S as *mut u8, self.ring.slots.slot);
        }
        self.ring.read.0.store(read.wrapping_add(1), Ordering::Release);
        true
    }

    /// How many chunks are waiting.
    pub fn len(&self) -> usize {
        let write = self.ring.write.0.load(Ordering::Acquire);
        let read = self.ring.read.0.load(Ordering::Relaxed);
        write.wrapping_sub(read) as usize
    }

    /// Whether the ring holds nothing.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_keeps_order() {
        let ring: Ring<[u16; 4]> = Ring::new(8);
        let mut p = ring.producer();
        let mut c = ring.consumer();
        for i in 0..5u16 {
            assert!(p.push(&[i, i, i, i]), "push {i}");
        }
        for i in 0..5u16 {
            let mut out = [0u16; 4];
            assert!(c.pop(&mut out), "pop {i}");
            assert_eq!(out, [i; 4], "slot {i}");
        }
        assert!(!c.pop(&mut [0u16; 4]), "empty after draining");
    }

    #[test]
    fn full_ring_refuses_without_blocking() {
        let ring: Ring<u32> = Ring::new(4);
        let mut p = ring.producer();
        assert!(p.push(&1) && p.push(&2) && p.push(&3) && p.push(&4));
        assert!(!p.push(&5), "full: push reports, never blocks");
        let mut c = ring.consumer();
        let mut out = 0u32;
        assert!(c.pop(&mut out) && out == 1);
        assert!(p.push(&5), "space freed");
    }

    #[test]
    fn capacity_is_power_of_two() {
        let ring: Ring<u8> = Ring::new(5);
        assert_eq!(ring.capacity(), 8);
    }

    #[test]
    fn producer_and_consumer_thread_together() {
        // The real shape: one thread fills, another drains, nothing blocks.
        let ring: Ring<u64> = Ring::new(16);
        let producer = ring.producer();
        let consumer = ring.consumer();
        let handle = std::thread::spawn(move || {
            let mut p = producer;
            let mut sent = 0u64;
            for i in 0..1000u64 {
                while !p.push(&i) {
                    std::thread::yield_now();
                }
                sent = i;
            }
            sent
        });
        let mut c = consumer;
        let mut last = u64::MAX;
        for _ in 0..1000 {
            let mut out = 0u64;
            while c.pop(&mut out) {
                assert!(out >= last, "order kept");
                last = out;
            }
        }
        assert_eq!(handle.join().unwrap(), 999);
        assert_eq!(last, 999);
    }
}