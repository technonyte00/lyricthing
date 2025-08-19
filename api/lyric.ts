import type { VercelRequest, VercelResponse } from '@vercel/node';


export interface LyricsResponse {
    richSynced: string | null;
    synced: string | null;
    unsynced: string | null;
    debugInfo: any;
}


function parseLrc(lrc: string) {
    const lines = lrc.split('\n');
    return lines.map(line => {
        const match = line.match(/\[(\d+):(\d+)\.(\d+)\](.*)/);
        if (!match) return { startTimeMs: 0, words: line.split('') };
        const minutes = parseInt(match[1]);
        const seconds = parseInt(match[2]);
        const hundredths = parseInt(match[3]);
        return { startTimeMs: (minutes * 60 + seconds + hundredths / 100) * 1000, words: match[4].split('') };
    });
}

function diffArrays(left: any[], right: any[], options: { comparator?: (a: any, b: any) => boolean }) {
    const comparator = options.comparator ?? ((a,b)=>a===b);
    const result = [];
    const max = Math.max(left.length, right.length);
    for (let i=0;i<max;i++){
        if (i<left.length && i<right.length && comparator(left[i], right[i])) {
            result.push({count:1,value:[left[i]]});
        } else {
            if (i<left.length) result.push({removed:true,count:1,value:[left[i]]});
            if (i<right.length) result.push({added:true,count:1,value:[right[i]]});
        }
    }
    return result;
}


class Musixmatch {
    private token: string | null = null;
    private cookies: { key: string, cookie: string }[] = [];
    private readonly ROOT_URL = 'https://apic-desktop.musixmatch.com/ws/1.1/';
    private hasAttemptedTokenRetry = false;

    private async _get(action: string, query: [string,string][], noCache=false): Promise<Response> {
        query.push(['app_id','web-desktop-app-v1.0']);
        if(this.token && action!=='token.get') query.push(['usertoken',this.token]);
        let url = new URL(this.ROOT_URL+action);
        query.forEach(([k,v])=>url.searchParams.set(k,v));

        url.searchParams.set("t",Date.now().toString());
        let response;
        let loopCount=0;
        do {
            const headers: Record<string,string> = {
                'User-Agent': 'Mozilla/5.0',
                'Accept':'application/json',
                'Origin':'https://www.musixmatch.com',
                'Referer':'https://www.musixmatch.com/'
            };
            if(this.cookies.length>0){
                headers['Cookie'] = this.cookies.map(c=>`${c.key}=${c.cookie}`).join(';');
            }
            response = await fetch(url.toString(),{headers,redirect:"manual"});
            const location = response.headers.get('Location');
            if(location) url = new URL(this.ROOT_URL+location);
            loopCount++;
            if(loopCount>5) throw new Error("too many redirects");
        } while(response.status===301||response.status===302);

        if(!response.body) throw new Error("Body missing");
        return response;
    }

    async getToken(bypass=false){
        if(bypass) this.token=null;
        const response = await this._get('token.get',[['user_language','en']],bypass);
        const data = await response.json();
        if(data.message.header.status_code===401) throw new Error("Token failed");
        this.token = data.message.body.user_token;
    }

    private async getLrcById(trackId:string|number): Promise<LyricsResponse|null>{
        const response = await this._get('track.subtitle.get',[['track_id',String(trackId)],['subtitle_format','lrc']]);
        if(!response.ok) return null;
        const data = await response.json();
        if(!data.message.body?.subtitle?.subtitle_body) return null;
        return {richSynced:null,synced:data.message.body.subtitle.subtitle_body,unsynced:null,debugInfo:null};
    }

    async getLrc(artist:string,track:string,album:string|null,enhanced=true,lrcLyrics:Promise<LyricsResponse|null>|null=null): Promise<LyricsResponse|null>{
        const query: [string,string][]=[['q_track',track],['q_artist',artist],['page_size','1'],['page','1']];
        if(album) query.push(['album',album]);
        let response = await this._get('matcher.track.get',query);
        let data = await response.json();
        if(data.message.header.status_code===401 && !this.hasAttemptedTokenRetry){
            this.hasAttemptedTokenRetry=true; this.cookies=[]; await this.getToken(true);
            response = await this._get('matcher.track.get',query); data=await response.json();
        }
        if(data.message.header.status_code!==200) return null;
        const trackId=data.message.body.track.track_id;
        const hasRichLyrics=data.message.body.track.has_richsync;
        const hasSubtitles=data.message.body.track.has_subtitles;
        if(hasRichLyrics && enhanced) return null;
        else if(hasSubtitles) return this.getLrcById(trackId);
        return null;
    }
}

const musix = new Musixmatch();


export default async function handler(req: VercelRequest, res: VercelResponse) {
    if(req.url?.includes('/lyric.txt')){
        const song = req.query.song as string;
        const artist = req.query.artist as string;
        const album = req.query.album as string|null ?? null;
        if(!song || !artist) return res.status(400).send('Missing query parameters');
        try{
            if(!musix.token) await musix.getToken();
            const lyrics = await musix.getLrc(artist,song,album,true,null);
            if(!lyrics) return res.status(404).send('Lyrics not found');
            const output = lyrics.richSynced??lyrics.synced??lyrics.unsynced??'No lyrics available';
            return res.status(200).setHeader('Content-Type','text/plain; charset=utf-8').send(output);
        } catch(err:any) {
            return res.status(500).send(`Error: ${err.message}`);
        }
    }
    return res.status(404).send('Not Found');
}
