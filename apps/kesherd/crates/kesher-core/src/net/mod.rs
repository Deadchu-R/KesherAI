//! Calls kesherd makes itself (docs/KESHERD.md, "The second split"). [`loopback`] reaches programs on this computer only;
//! [`https`] reaches public web addresses, and only those, over verified TLS. [`url`] reads an address and [`address`]
//! says which ones are private; the agent's web tools use both.

pub mod address;
pub mod https;
pub mod loopback;
pub mod url;
