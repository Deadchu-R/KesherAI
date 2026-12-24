//! Calls kesherd makes itself (docs/KESHERD.md, "The second split"). [`loopback`] reaches programs on this computer only;
//! [`https`] reaches public web addresses, and only those, over verified TLS.

pub mod https;
pub mod loopback;
