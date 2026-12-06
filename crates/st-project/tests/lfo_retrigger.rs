//! `lfoRetrigger` / `lfo2Retrigger`: absent reads as true (every note restarts the LFO, the
//! behaviour of projects saved before the fields existed) and stays absent when saved.

mod common;

use common::fixture;
use serde_json::{json, Value};
use st_project::Project;

#[test]
fn retrigger_defaults_to_on_and_reads_its_booleans() {
    let text = fixture("blank.json");
    let old = Project::from_json(&text).unwrap();
    let instrument = &old.instruments.as_ref().unwrap()[0];
    assert!(instrument.lfo_retrigger() && instrument.lfo2_retrigger());
    let saved = old.to_value();
    assert!(saved["instruments"][0].get("lfoRetrigger").is_none() && saved["instruments"][0].get("lfo2Retrigger").is_none());

    let mut value: Value = serde_json::from_str(&text).unwrap();
    value["instruments"][0]["lfoRetrigger"] = json!(false);
    value["instruments"][0]["lfo2Retrigger"] = json!(true);
    let free = Project::from_value(value).unwrap();
    free.validate().expect("valid");
    let instrument = &free.instruments.as_ref().unwrap()[0];
    assert!(!instrument.lfo_retrigger() && instrument.lfo2_retrigger());
    let saved = free.to_value();
    assert_eq!((saved["instruments"][0]["lfoRetrigger"].as_bool(), saved["instruments"][0]["lfo2Retrigger"].as_bool()), (Some(false), Some(true)));
}
