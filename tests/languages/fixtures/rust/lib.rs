//! Crate docs.
use std::collections::HashMap;
use crate::config::{self, Settings as Cfg, db::*};
use super::util::parse;

mod config;
pub mod routes;

/// Maximum users.
pub const MAX: usize = 10;

/// A user.
#[derive(Debug)]
pub struct User {
    pub name: String,
    age: u32,
}

pub trait Greeter {
    fn greet(&self) -> String;
}

impl Greeter for User {
    fn greet(&self) -> String {
        format!("hi {}", self.name)
    }
}

impl User {
    /// Creates a user.
    pub fn new(name: &str) -> Self {
        let key = std::env::var("KEY").unwrap();
        let cfg = Cfg::load();
        User { name: parse(name), age: 0 }
    }
}

fn helper() {}
