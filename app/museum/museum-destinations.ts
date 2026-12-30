export type MuseumDestination={id:string;title:string;wing:string;aliases:string[];status:"planned"|"open";waypoint:{target:[number,number,number];yaw:number;pitch:number;distance:number}};
export const museumDestinations:MuseumDestination[]=[
{id:"aviation-aerobatics",title:"Aerobatics & Precision Flight",wing:"Aviation & Space",aliases:["aerobatics","aerobatic flying","air show","airshow","stunt flying","stunt planes","precision flying","aviation aerobatics"],status:"planned",waypoint:{target:[-7,3,-8],yaw:-.55,pitch:-.12,distance:17}},
{id:"faberge-eggs",title:"The Fabergé Eggs",wing:"Arts & Design",aliases:["faberge","faberge egg","faberge eggs","fabergé","fabergé egg","fabergé eggs","imperial eggs","imperial russian eggs"],status:"planned",waypoint:{target:[8,2,-8],yaw:.6,pitch:-.1,distance:16}},
{id:"egyptology",title:"Ancient Egypt & Egyptology",wing:"Human History & Archaeology",aliases:["egyptology","ancient egypt","egypt","egyptian gallery","egyptian artifacts","pharaohs","mummies","pyramids","king tut","tutankhamun"],status:"planned",waypoint:{target:[8,2,8],yaw:2.4,pitch:-.12,distance:17}},
{id:"natural-history",title:"Natural History",wing:"Natural History",aliases:["natural history","dinosaurs","fossils","prehistoric life"],status:"planned",waypoint:{target:[0,2,0],yaw:0,pitch:-.12,distance:19}},
{id:"gems-minerals",title:"Gems, Minerals & Crystals",wing:"Gems & Minerals",aliases:["gems","gemstones","minerals","crystals","geodes","amethyst"],status:"planned",waypoint:{target:[10,2,1],yaw:1.2,pitch:-.1,distance:16}}
];
const norm=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
export function resolveMuseumDestination(query:string){const q=norm(query);if(!q)return null;const matches=museumDestinations.flatMap(d=>[d.title,...d.aliases].map(a=>({d,a:norm(a)}))).filter(x=>x.a&&(q.includes(x.a)||x.a.includes(q))).sort((a,b)=>b.a.length-a.a.length);return matches[0]?.d??null;}
