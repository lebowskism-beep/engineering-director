import { describe, expect, it } from "vitest";
import { normalizeMuseumQuery, resolveMuseumDestination, resolveMuseumDestinationDetailed } from "./museum-destinations";
import { planMuseumRoute } from "./museum-route-graph";

describe("museum natural-language destination resolution",()=>{
 it("normalizes accents, punctuation, and spacing",()=>expect(normalizeMuseumQuery("  Fabergé   EGGS! ")).toBe("faberge eggs"));
 it.each(["take me to the aviation exhibit about aerobatics","aerobatic flying","air show","stunt planes"])("resolves aerobatics: %s",q=>expect(resolveMuseumDestination(q)?.id).toBe("aviation-aerobatics"));
 it.each(["Let's go to the Fabergé egg exhibit","faberge eggs","imperial Russian eggs"])("resolves Fabergé: %s",q=>expect(resolveMuseumDestination(q)?.id).toBe("faberge-eggs"));
 it.each(["Let's see the egyptology exhibit","ancient Egypt","King Tut"])("resolves Egyptology: %s",q=>expect(resolveMuseumDestination(q)?.id).toBe("egyptology"));
 it("does not guess on empty or unrelated requests",()=>{expect(resolveMuseumDestination("")).toBeNull();expect(resolveMuseumDestination("find the cafeteria")).toBeNull();});
 it("returns a structured not-found result",()=>expect(resolveMuseumDestinationDetailed("take me to the moon cafe").status).toBe("not-found"));
});

describe("museum route planning",()=>{
 it("does not treat planned edges as traversable by default",()=>expect(planMuseumRoute("atrium","aviation-wing")).toBeNull());
 it("can preview planned routes only when explicitly requested",()=>expect(planMuseumRoute("atrium","aviation-wing",{includePlanned:true})).toEqual(["atrium","aviation-wing"]));
 it("returns a zero-length route for the current node",()=>expect(planMuseumRoute("atrium","atrium")).toEqual(["atrium"]));
 it("rejects unknown graph nodes",()=>expect(planMuseumRoute("unknown","atrium",{includePlanned:true})).toBeNull());
 it("respects accessible-only route filtering",()=>expect(planMuseumRoute("atrium","aviation-wing",{includePlanned:true,accessibleOnly:true})).toEqual(["atrium","aviation-wing"]));
});
